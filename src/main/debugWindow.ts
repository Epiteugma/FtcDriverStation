import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'path';

// Pages served by the robot
const tools = {
    dashboard: { title: 'FTC Dashboard', url: (ip: string) => `http://${ip}:8080/dash/` },
    panels: { title: 'Panels', url: (ip: string) => `http://${ip}:8001/` },
};

const windows = new Map<string, BrowserWindow>();

ipcMain.handle('openDebugTool', (_, ip, tool) => open(ip, tool));

export function closeDebugWindows() {
    for (let window of windows.values()) window.close();
}

// Returns false when the robot does not serve the tool
async function open(ip: string, tool: keyof typeof tools) {
    let { title, url } = tools[tool];
    let page = url(ip);

    if (windows.has(page)) {
        windows.get(page)!.show();
        return true;
    }

    let response = await fetch(page, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    response?.body?.cancel();
    if (!response?.ok) return false;
    if (windows.has(page)) return true;

    let window = new BrowserWindow({
        title,
        width: 1200,
        height: 800,
        webPreferences: {
            preload: join(app.getAppPath(), 'build/debugPreload.js'),
        },
    });

    windows.set(page, window);
    window.on('closed', () => windows.delete(page));
    window.removeMenu();

    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => {
        if (new URL(event.url).host !== new URL(page).host) event.preventDefault();
    });

    window.loadURL(page).catch(() => {});
    return true;
}
