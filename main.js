const { app, BrowserWindow, ipcMain, systemPreferences, shell, desktopCapturer, globalShortcut } = require('electron')
require('dotenv').config({ path: require('path').join(__dirname, 'env', '.env') });
const path = require('path')
const fs = require('fs')

const http = require('http')
const url = require('url')
const tmp = require('tmp');

// Global variables
let mainWindow = null
let currentTranscript = ''
let answerDebounceTimer = null
let currentUser = null
let userResume = null;
let userOpenAIKey = null;

// Track window visibility for Ctrl+G shortcut
let isWindowVisible = true;

// Define path for user profile data
const userProfilePath = path.join(app.getPath('userData'), 'userProfile.json');

// Create a backup of window position and size for restoring
let windowState = {
    width: 500,
    height: 400,
    x: null,
    y: null
};

// Add this to track if we're in screen sharing mode
let isInScreenSharingMode = false;

// Add this near the top with other platform-specific code
const isWindows = process.platform === 'win32';

// Update the createWindow function
function createWindow() {
    console.log('Creating main window...');
    // Configure window options with screen sharing compatibility in mind
    const windowOptions = {
        width: 500,
        height: 400,
        alwaysOnTop: true,
        transparent: true, // Enable window transparency
        frame: true,
        skipTaskbar: true, // Always hide from Alt+Tab and taskbar
        icon: path.join(__dirname, isWindows ? 'assets/icons/icon.ico' : 'assets/icons/icon.png'),
        backgroundColor: '#00000000', // Fully transparent, will show black if content is black
        titleBarStyle: 'default',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false,
            webSecurity: true,
            show: true
        }
    };

    // Create the window
    mainWindow = new BrowserWindow(windowOptions);
    // Hide the native menu bar (File, Edit, View, etc.)
    mainWindow.setMenuBarVisibility(false);
    mainWindow.setAutoHideMenuBar(true);
    console.log('Main window created with options:', windowOptions);


    // Load the HTML file
    mainWindow.loadFile('index.html');

    // Set window opacity to 0.85 for a translucent effect
    mainWindow.setOpacity(0.85);

    // Set up window for screen exclusion compatibility
    mainWindow.setSkipTaskbar(true);
    if (process.platform === 'darwin') {
        mainWindow.once('ready-to-show', () => {
            console.log('Window ready-to-show on macOS');
            mainWindow.show();
            mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
            mainWindow.setWindowButtonVisibility(true);
            app.dock.show();
            mainWindow.moveTop();
            mainWindow.setAlwaysOnTop(true, "floating", 1);
            mainWindow.setSkipTaskbar(true);
            console.log('Window setup complete on macOS');
        });
    } else if (isWindows) {
        console.log('Setting up Windows-specific window properties');
        app.setAppUserModelId('com.lazyjobseeker.angel');
        mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
        mainWindow.setSkipTaskbar(true);
        console.log('Windows window setup complete');
    }

    console.log('Main window created');

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}


app.whenReady().then(() => {
    // Register Ctrl+H shortcut for screenshot globally
    globalShortcut.register('Control+H', async () => {
        if (!mainWindow) return;
        await takeScreenshotAndAskGemini();
    });

    try {
        if (fs.existsSync(userProfilePath)) {
            const data = fs.readFileSync(userProfilePath, 'utf8');
            const profile = JSON.parse(data);
            if (profile.resume) {
                userResume = profile.resume;
                console.log('User resume loaded from disk.');
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('profile-status', true);
                }
            }
        }
    } catch (error) {
        console.error('Failed to load user profile:', error);
    }
    createWindow();

    // Register Ctrl+G shortcut to toggle window visibility
    globalShortcut.register('Control+G', () => {
        if (!mainWindow) return;
        if (isWindowVisible) {
            mainWindow.hide(); isWindowVisible = false;
        } else {
            if (typeof mainWindow.showInactive === 'function') {
                mainWindow.showInactive();
            } else {
                mainWindow.show();
            }
            isWindowVisible = true;
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit()
    }
})

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
    }
})

process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error)
})

process.on('unhandledRejection', (error) => {
    console.error('Unhandled Rejection:', error)
})

ipcMain.on('set-openai-key', (event, key) => {
    userOpenAIKey = key && key.trim() ? key.trim() : null;
    console.log('Received new OpenAI API key from UI:', userOpenAIKey ? '[REDACTED]' : '[empty]');
});

ipcMain.on('set-user-resume', (event, resume) => {
    userResume = resume;
    console.log('User resume updated');
    try {
        let profile = {};
        if (fs.existsSync(userProfilePath)) {
            const data = fs.readFileSync(userProfilePath, 'utf8');
            profile = JSON.parse(data);
        }
        profile.resume = resume;
        fs.writeFileSync(userProfilePath, JSON.stringify(profile, null, 2));
        console.log('User resume saved to disk');
    } catch (error) {
        console.error('Failed to save user resume:', error);
    }
});

// --- Screenshot + Gemini logic ---
const fetch = require('node-fetch');

ipcMain.handle('take-screenshot', async () => {
    return await takeScreenshotAndAskGemini();
});

async function takeScreenshotAndAskGemini() {
    if (!mainWindow) return null;
    try {
        // Exclude window from capture
        try { mainWindow.setContentProtection(true); } catch (e) { /* ignore */ }
        mainWindow.setSkipTaskbar(true);
        mainWindow.hide();
        // Ensure window is hidden before screenshot
        await new Promise(r => setTimeout(r, 1500));

        // Capture primary screen
        const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: 1920, height: 1080 }
        });
        if (!sources || sources.length === 0) {
            mainWindow.show();
            return null;
        }
        const screenSource = sources[0];
        const pngBuffer = screenSource.thumbnail.toPNG();
        const base64Image = pngBuffer.toString('base64');

        // Build Gemini request
        const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
        const geminiEndpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=' + GEMINI_API_KEY;
    const prompt = "You are a smart problem-solving assistant...";

        const body = {
            contents: [
                {
                    parts: [
                        { text: prompt },
                        {
                            inline_data: {
                                mime_type: 'image/png',
                                data: base64Image
                            }
                        }
                    ]
                }
            ]
        };

        const res = await fetch(geminiEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const json = await res.json();
        const answer = json.candidates?.[0]?.content?.parts?.[0]?.text || 'No answer from Gemini.';

        if (mainWindow && !mainWindow.isDestroyed()) {
            try { mainWindow.setContentProtection(true); } catch (e) { /* ignore */ }
            if (typeof mainWindow.showInactive === 'function') {
                mainWindow.showInactive();
            } else {
                mainWindow.show();
            }
            mainWindow.webContents.send('answer', '[Screenshot Q&A]:\n' + answer);
        }
        return answer;
    } catch (err) {
        console.error('takeScreenshotAndAskGemini error:', err);
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (typeof mainWindow.showInactive === 'function') {
                mainWindow.showInactive();
            } else {
                mainWindow.show();
            }
            mainWindow.webContents.send('answer', 'Error taking screenshot or getting Gemini answer: ' + (err.message || 'Unknown error'));
        }
        return null;
    }
}

ipcMain.on('toggle-screen-sharing-mode', (event, isScreenSharing) => {
    console.log(`Toggle screen sharing mode called with: ${isScreenSharing}`);
    if (!mainWindow) {
        console.error('Main window is null when trying to toggle screen sharing mode');
        return;
    }
    if (!isInScreenSharingMode) {
        const position = mainWindow.getPosition();
        const size = mainWindow.getSize();
        windowState = {
            width: size[0],
            height: size[1],
            x: position[0],
            y: position[1]
        };
        console.log('Saved window state:', windowState);
    }
    isInScreenSharingMode = isScreenSharing;
    try {
        if (isScreenSharing) {
            console.log('Enabling screen sharing protection...');
            if (process.platform === 'darwin') {
                mainWindow.setContentProtection(true);
                mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
                mainWindow.setAlwaysOnTop(true, "floating", 1);
                mainWindow.setWindowButtonVisibility(false);
                mainWindow.setOpacity(0.99);
                const bounds = mainWindow.getBounds();
                mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width + 1, height: bounds.height });
                setTimeout(() => {
                    mainWindow.setBounds(bounds);
                    mainWindow.setVibrancy('popover');
                    setTimeout(() => {
                        mainWindow.setVibrancy(null);
                    }, 50);
                }, 10);
                app.dock.hide();
            } else if (process.platform === 'win32') {
                mainWindow.setContentProtection(true);
                mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
                mainWindow.setSkipTaskbar(true);
                const bounds = mainWindow.getBounds();
                mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width + 1, height: bounds.height });
                setTimeout(() => {
                    mainWindow.setBounds(bounds);
                }, 10);
            }
            mainWindow.webContents.send('screen-sharing-active', true);
            console.log('Screen sharing protection enabled');
        } else {
            console.log('Disabling screen sharing protection...');
            if (process.platform === 'darwin') {
                mainWindow.setOpacity(1.0);
                mainWindow.setWindowButtonVisibility(true);
                mainWindow.setVisibleOnAllWorkspaces(false);
                app.dock.show();
                mainWindow.setAlwaysOnTop(true, "floating", 1);
            } else if (process.platform === 'win32') {
                mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
            }
            mainWindow.setContentProtection(false);
            const bounds = mainWindow.getBounds();
            mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width + 1, height: bounds.height });
            setTimeout(() => {
                mainWindow.setBounds(bounds);
            }, 10);
            mainWindow.webContents.send('screen-sharing-active', false);
            console.log('Screen sharing protection disabled');
        }
    } catch (error) {
        console.error('Error toggling screen sharing mode:', error);
        try {
            mainWindow.setAlwaysOnTop(true);
            mainWindow.setContentProtection(false);
            if (process.platform === 'darwin') {
                app.dock.show();
            }
        } catch (restoreError) {
            console.error('Failed to restore window state:', restoreError);
        }
    }
});