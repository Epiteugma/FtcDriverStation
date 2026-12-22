import { contextBridge } from 'electron';

// Dashboard and Panels can send gamepads to the robot too, only the driver station should
contextBridge.executeInMainWorld({
    func: () => {
        navigator.getGamepads = () => [];
    },
});
