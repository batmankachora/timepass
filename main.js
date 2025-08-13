const { app, BrowserWindow, ipcMain, systemPreferences, shell, desktopCapturer, globalShortcut } = require('electron')
require('dotenv').config({ path: require('path').join(__dirname, 'env', '.env') });
const path = require('path')
const fs = require('fs')

const http = require('http')
const url = require('url')
const tmp = require('tmp');

// Global variables
let mainWindow = null
// let recording = null
// let isRecording = false
let currentTranscript = ''
let answerDebounceTimer = null
let currentUser = null
let userResume = null; // New: Global variable to store user's resume
// Add a variable to store the user-provided OpenAI key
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

// Initialize OpenAI client with simple configuration
// Remove the global openai instance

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
    transparent: false,
    frame: true,
    skipTaskbar: false,
    icon: path.join(__dirname, isWindows ? 'assets/icons/icon.ico' : 'assets/icons/icon.png'),
    backgroundColor: '#FFFFFF',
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
  console.log('Main window created with options:', windowOptions);
  
  // Load the HTML file
  mainWindow.loadFile('index.html');
  
  // Set up window for screen exclusion compatibility
  if (process.platform === 'darwin') {
    mainWindow.once('ready-to-show', () => {
      console.log('Window ready-to-show on macOS');
      mainWindow.show();
      
      // Initialize with properties that make exclusion work better
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      mainWindow.setWindowButtonVisibility(true);
      
      // Move to front to establish window layering
      app.dock.show();
      mainWindow.moveTop();
      
      // Ensure always on top is set
      mainWindow.setAlwaysOnTop(true, "floating", 1);
      
      console.log('Window setup complete on macOS');
    });
  } else if (isWindows) {
    // Windows-specific setup
    console.log('Setting up Windows-specific window properties');
    mainWindow.setSkipTaskbar(false);
    app.setAppUserModelId('com.lazyjobseeker.angel');
    
    // Ensure always on top is set for Windows
    mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
    
    console.log('Windows window setup complete');
  }
  
  console.log('Main window created');

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Remove recognizeStream, speechClient, and all related variables and functions
// Remove all code in ipcMain.on('toggle-recording') and ipcMain.on('stream-audio-chunk') related to streaming
// Only keep the logic for handling full audio in ipcMain.on('audio-data')

// In ipcMain.on('audio-data', ...):
//   - When audio is received, send it to OpenAI Whisper
//   - When Whisper returns, send the transcript to the renderer and then to OpenAI for the answer
//   - Show errors if Whisper fails

// Remove all code for loading/saving user profiles from disk
// ... existing code ...

app.whenReady().then(() => {
  // On app start, show a modal (via IPC) to request the resume from the user
  // Store the resume in memory for the session only
  // Only allow the assistant/chat UI to work after the resume is provided
  // Remove any references to the Google Cloud credentials JSON file
  // Remove all IPC handlers related to sign-in, check-auth, sign-out, and user profile persistence
  // Remove all code that references or uses firebase-config.js
  // Load user profile from disk on app start
  try {
    if (fs.existsSync(userProfilePath)) {
      const data = fs.readFileSync(userProfilePath, 'utf8');
      const profile = JSON.parse(data);
      if (profile.resume) {
        userResume = profile.resume;
        console.log('User resume loaded from disk.');
        // Send initial profile status to renderer if window exists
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
      mainWindow.show(); isWindowVisible = true;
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

// Add IPC handler to receive and update the API key from the renderer
ipcMain.on('set-openai-key', (event, key) => {
  userOpenAIKey = key && key.trim() ? key.trim() : null;
  console.log('Received new OpenAI API key from UI:', userOpenAIKey ? '[REDACTED]' : '[empty]');
});

// Add IPC handler for resume updates
ipcMain.on('set-user-resume', (event, resume) => {
  userResume = resume;
  console.log('User resume updated');
  
  // Save the updated resume to the user profile file
  try {
    let profile = {};
    
    // Load existing profile if it exists
    if (fs.existsSync(userProfilePath)) {
      const data = fs.readFileSync(userProfilePath, 'utf8');
      profile = JSON.parse(data);
    }
    
    // Update resume in profile
    profile.resume = resume;
    
    // Save updated profile
    fs.writeFileSync(userProfilePath, JSON.stringify(profile, null, 2));
    console.log('User resume saved to disk');
  } catch (error) {
    console.error('Failed to save user resume:', error);
  }
}); // ✅ closed the handler properly

// --- Screenshot + Gemini logic ---
const fetch = require('node-fetch');
 
  // IPC handler for screenshot-to-Gemini
  ipcMain.handle('take-screenshot', async () => {
    return await takeScreenshotAndAskGemini();
  });
async function takeScreenshotAndAskGemini() {
  if (!mainWindow) return null;
  try {
    // Exclude window from capture and hide from Alt+Tab
    try { mainWindow.setContentProtection(true); } catch(e) { /* ignore */ }
    mainWindow.setSkipTaskbar(true);
    mainWindow.hide();
    await new Promise(r => setTimeout(r, 300));

    // Capture primary screen
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 }
    });
    if (!sources || sources.length === 0) {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
      return null;
    }
    const screenSource = sources[0];
    const pngBuffer = screenSource.thumbnail.toPNG();
    const base64Image = pngBuffer.toString('base64');

    // Build Gemini request
    const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
    const geminiEndpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent?key=' + GEMINI_API_KEY;
    const prompt = `You are a smart problem-solving assistant.

The image provided will either contain:
- if it is not a programming question, repeat the question once while giving answer and please give the fully correct answer i request you bro,
- Programming questions with code,
- Multiple-choice questions (MCQs),
- Logical reasoning images (like dice, patterns, number series, etc.),
- OR diagrams and aptitude-type problems.

Your tasks:
1. First understand the type of question shown in the image.
2. If it's a programming problem, generate full code in the language you see in the screen shot (Python/C++/Java) that solves it accurately and explain the logic briefly.
3. If it's an MCQ,first do the question from your side without seeing the options and if your answer does not match the given options just tell the answer according to you not the option you see.
4. If it's a logical reasoning question (like dice), carefully compare the different positions and deduce the correct answer, with explanation.
5. Never hallucinate. If unsure, say "Insufficient data".

Formatting instructions:
- Always use clear section headings (like "Question", "Answer", "Code", "Explanation").
- Use Markdown formatting for code blocks and lists.
- Make the output easy to read and visually organized.
- Only output one clear solution at the end.
`;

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

    // Show window again and send result to renderer
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
      try { mainWindow.setContentProtection(true); } catch(e){ /* ignore */ }
      mainWindow.webContents.send('answer', '[Screenshot Q&A]:\n' + answer);
    }
    return answer;
  } catch (err) {
    console.error('takeScreenshotAndAskGemini error:', err);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setSkipTaskbar(false);
      mainWindow.show();
      mainWindow.webContents.send('answer', 'Error taking screenshot or getting Gemini answer: ' + (err.message || 'Unknown error'));
    }
    return null;
  }
}


// end of app.whenReady

ipcMain.on('toggle-screen-sharing-mode', (event, isScreenSharing) => {
  console.log(`Toggle screen sharing mode called with: ${isScreenSharing}`);
  if (!mainWindow) {
    console.error('Main window is null when trying to toggle screen sharing mode');
    return;
  }
  // Get current window position and size if not in sharing mode already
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
        // Force window redraw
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
        // Force window redraw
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
        mainWindow.setSkipTaskbar(false);
        mainWindow.setAlwaysOnTop(true, "screen-saver", 1);
      }
      mainWindow.setContentProtection(false);
      // Force window redraw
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
    // Attempt to restore window state
    try {
      mainWindow.setAlwaysOnTop(true);
      mainWindow.setContentProtection(false);
      if (process.platform === 'darwin') {
        app.dock.show();
      } else if (process.platform === 'win32') {
        mainWindow.setSkipTaskbar(false);
      }
    } catch (restoreError) {
      console.error('Failed to restore window state:', restoreError);
    }
  }
});
