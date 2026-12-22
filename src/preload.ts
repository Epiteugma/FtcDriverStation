import { ipcRenderer, contextBridge } from 'electron';

export function sendPacket(packet: ArrayBuffer, to: string) {
    ipcRenderer.send('send', packet, to);
}

export function onPacket(listener: (packet: ArrayBuffer, from: string) => any) {
    ipcRenderer.on('packet', (_, packet, from) => listener(packet, from));
}

export function close() {
    ipcRenderer.send('close');
}

export function onClose(listener: () => any) {
    ipcRenderer.on('close', listener);
}

contextBridge.exposeInMainWorld('robocol', {
    gamepadDebug: process.env.FTCDS_GAMEPAD_DEBUG === '1',
    rumbleDebug: process.env.FTCDS_RUMBLE_DEBUG === '1' || process.env.FTCDS_GAMEPAD_DEBUG === '1',
    rumble: (vendor: string, product: string, large: number, small: number) => ipcRenderer.invoke('rumble', vendor, product, large, small),
    openDebugTool: (ip: string, tool: string) => ipcRenderer.invoke('openDebugTool', ip, tool),
    sendPacket,
    onPacket,
    close,
    onClose,
});
