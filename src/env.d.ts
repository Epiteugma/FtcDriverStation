declare interface Window {
    robocol: {
        sendPacket(packet: ArrayBuffer, to: string): void;
		onPacket(listener: (packet: ArrayBuffer, from: string) => any): void;
		close(): void;
		onClose(listener: () => any): void;
		rumble(vendor: string, product: string, large: number, small: number): Promise<{ ok: boolean; via: string; error?: string; }>;
		gamepadDebug: boolean;
		rumbleDebug: boolean;
    };
}
