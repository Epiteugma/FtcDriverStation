import { deserialize, type DeserializeResult } from '../librobocol/serialization';
import PeerDiscovery, { PeerType } from '../librobocol/packets/peerDiscovery';
import Heartbeat from '../librobocol/packets/heartbeat';
import Telemetry from '../librobocol/packets/telemetry';
import { RobotState } from '../librobocol/types';
import Command from '../librobocol/packets/command';
import Gamepad, { GamepadID } from '../librobocol/packets/gamepad';
import { parseRumbleEffect, parseVendorProduct, RumblePlayer } from './rumble';

export const connection = $state({
    remote: null,
    overridden: false,
    active: true,

    commandQueue: new Map<Command, number[]>(),

    seqNum: 0,
    lastHeartbeat: 0,

    gamepad1: {
        index: -1,
        latestData: null,
        needsUpdate: false,
        releasedAt: 0,
        bindLock: false,
        keyboard: false,
    },

    gamepad2: {
        index: -1,
        latestData: null,
        needsUpdate: false,
        releasedAt: 0,
        bindLock: false,
        keyboard: false,
    },
});

export const DEFAULT_OP_MODE_NAME = '$Stop$Robot$';

export enum OpModeState {
    Init, Looping
}

export const robot = $state({
    batteryLevel: 0,
    state: RobotState.Unknown,

    opModes: [],
    opModeState: OpModeState.Looping,
    activeOpMode: DEFAULT_OP_MODE_NAME,

    configurations: [],
    deviceList: {},
    activeConfiguration: null,
    onConfigurationResponse: null,
    onScanResponse: null,
    onModuleDiscoveryResponse: null,

    systemTelemetry: null,
    telemetry: null,
});

export const robotControl = $state({
    selectedOpMode: '',
    queuedOpMode: '',

    timer: {
        useAuto: false,
        useTeleOp: false,
        initTeleOp: false,

        start: null,
        time: 0,
        formatted: '0:00',
    },
});

// Transient notice shown at the top of the telemetry panel (gamepad bind/unbind, keyboard toggles)
export const notice = $state({ text: '', id: 0 });
let noticeTimer: any = null;

export function showNotice(text: string, ms = 4000) {
    notice.text = text;
    notice.id++;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.text = ''), ms);
}

const rumbleDebug = window.robocol.rumbleDebug;
const rumbleLog = (...args: any[]) => { if (rumbleDebug) console.log('[rumble]', ...args); };

// Rumble backend: Gamepad.vibrationActuator for standard-mapped pads that have one,
// otherwise the main-process hidraw fallback (DS4 output report 0x05) matched by vendor/product from Gamepad.id.
function rumbleOutput(user: number, large: number, small: number, durationMs: number) {
	const slot = user === 1 ? connection.gamepad1 : connection.gamepad2;

	if (slot.keyboard || slot.index < 0) {
		rumbleLog(`user ${user}: no physical gamepad bound, skipped`, { large, small, durationMs });
		return;
	}

	const pad = navigator.getGamepads()[slot.index];

	if (!pad) {
		rumbleLog(`user ${user}: gamepad ${slot.index} gone`);
		return;
	}

    const actuator = (pad as any).vibrationActuator;
    const vp = parseVendorProduct(pad.id);

    if ((pad.mapping === 'standard' && actuator) || !vp) return rumbleOutputActuator(pad, user, large, small, durationMs);

    window.robocol.rumble(vp.vendor, vp.product, large, small).then((r: any) => {
        rumbleLog(`user ${user}: hidraw`, { large, small, durationMs }, r);
        if (!r?.ok && (r?.error === 'no-device' || r?.error === 'unsupported-platform')) rumbleOutputActuator(pad, user, large, small, durationMs);
    }).catch((e: any) => rumbleLog('hidraw ipc failed', e));
}

function rumbleOutputActuator(pad: globalThis.Gamepad, user: number, large: number, small: number, durationMs: number) {
	const actuator = (pad as any).vibrationActuator;

	if (!actuator) {
		rumbleLog(`user ${user}: no vibrationActuator and no hidraw device for`, pad.id);
		return;
	}

	const result: Promise<any> = large || small ? actuator.playEffect('dual-rumble', {
		duration: durationMs > 0 ? durationMs : 5000,
		strongMagnitude: large / 255,
		weakMagnitude: small / 255,
	}) : actuator.reset();

	result.then(() => {
		rumbleLog(`user ${user}: vibrationActuator`, { large, small, durationMs });
	}).catch((e) => {
		rumbleLog('vibrationActuator failed', e);
	});
}

export const rumble = new RumblePlayer(rumbleOutput);

export const popouts = $state({
    stackTrace: null,
    graphing: null,
    fieldView: null,
});

export const TELEMETRY_SYSTEM_NONE_KEY = '$System$None$';
export const TELEMETRY_SYSTEM_ERROR_KEY = '$System$Error$';
export const TELEMETRY_SYSTEM_WARNING_KEY = '$System$Warning$';
export const TELEMETRY_NUMBER_LINE_REGEX = /^(.*) : 0*(-?[0-9]+(?:\.[0-9]+)?)$/g;

const BATTERY_LEVEL_KEY = '$Robot$Battery$Level$';
const NO_VOLTAGE_SENSOR_KEY = '$no$voltage$sensor$';
const ASSUME_DISCONNECT_TIMER = 2000;

let tick = 0;
const handled: string[] = []; // the robot repeats a command when our ack is lost

const discovery = new PeerDiscovery().serialize();

export enum Commands {
    InitOpMode = 'CMD_INIT_OP_MODE',
    RunOpMode = 'CMD_RUN_OP_MODE',

    RequestActiveConfig = 'CMD_REQUEST_ACTIVE_CONFIG',
    RequestConfigurations = 'CMD_REQUEST_CONFIGURATIONS',
    RequestConfigurationsResp = 'CMD_REQUEST_CONFIGURATIONS_RESP',
    RequestParticularConfiguration = 'CMD_REQUEST_PARTICULAR_CONFIGURATION',
    RequestParticularConfigurationResp = 'CMD_REQUEST_PARTICULAR_CONFIGURATION_RESP',
    RequestUserDeviceTypes = 'CMD_REQUEST_USER_DEVICE_TYPES',
    RequestOpModeList = 'CMD_REQUEST_OP_MODE_LIST',
    SaveConfiguration = 'CMD_SAVE_CONFIGURATION',
    RestartRobot = 'CMD_RESTART_ROBOT',

    Scan = 'CMD_SCAN',
    ScanResp = 'CMD_SCAN_RESP',
    DiscoverLynxModules = 'CMD_DISCOVER_LYNX_MODULES',
    DiscoverLynxModulesResp = 'CMD_DISCOVER_LYNX_MODULES_RESP',

    ActivateConfig = 'CMD_ACTIVATE_CONFIGURATION',
    DeleteConfig = 'CMD_DELETE_CONFIGURATION',

    NotifyActiveConfiguration = 'CMD_NOTIFY_ACTIVE_CONFIGURATION',
    NotifyUserDeviceList = 'CMD_NOTIFY_USER_DEVICE_LIST',
    NotifyOpModeList = 'CMD_NOTIFY_OP_MODE_LIST',
    NotifyInitOpMode = 'CMD_NOTIFY_INIT_OP_MODE',
    NotifyRunOpMode = 'CMD_NOTIFY_RUN_OP_MODE',
    ShowStacktrace = 'CMD_SHOW_STACKTRACE',
    RumbleEffect = 'CMD_RUMBLE_EFFECT',
}

function onTimerEnd() {
    let runningOpMode = robot.opModes.find(o => o.name === robot.activeOpMode);
    if (runningOpMode.flavor === 'SYSTEM') return;

    robotControl.timer.start = null;

    switch (runningOpMode.flavor) {
        case 'TELEOP':
            if (robotControl.timer.time === 120 && robot.opModeState === OpModeState.Looping) {
                stopOpMode();
            } else if (robotControl.timer.time === 8 && robot.opModeState === OpModeState.Init) {
                sendCommand(Commands.RunOpMode, robot.activeOpMode);
            }

            break;
        case 'AUTONOMOUS':
            if (robot.opModeState !== OpModeState.Looping) return;

            if (robotControl.timer.initTeleOp && robotControl.queuedOpMode) {
                robotControl.timer.time = 8;
                robotControl.timer.start = Date.now();

                robotControl.selectedOpMode = robotControl.queuedOpMode;
                sendCommand(Commands.InitOpMode, robotControl.selectedOpMode);
            } else {
                stopOpMode();
            }

            break;
    }
}

function tickTimer() {
    let selectedOpMode = robot.opModes.find(o => o.name === robotControl.selectedOpMode);
    let queuedOpMode = robot.opModes.find(o => o.name === robotControl.queuedOpMode);

    let time: number;

    if (!robotControl.timer.start) {
        robotControl.timer.time = time = robotControl.timer.useAuto && selectedOpMode && selectedOpMode.flavor === 'AUTONOMOUS' ? 30 : robotControl.timer.useTeleOp && selectedOpMode && selectedOpMode.flavor === 'TELEOP' ? 120 : 0;
    } else {
        let elapsed = (Date.now() - robotControl.timer.start) / 1e3;
        time = robotControl.timer.time - elapsed;

        if (time <= 0) {
            time = 0;
            onTimerEnd();
        }

        time++;
    }

    time += robotControl.timer.useTeleOp && queuedOpMode ? 120 : 0;
    robotControl.timer.formatted = ~~(time / 60) + ':' + (~~(time % 60) + '').padStart(2, '0');
}

// Called every 20 ms. SDK 12 rates: gamepads every 40 ms, heartbeat every 100 ms
export function loop() {
    tick++;
    tickTimer();

    if (!connection.active || Date.now() - connection.lastHeartbeat > ASSUME_DISCONNECT_TIMER && !!connection.remote) {
        if (connection.remote) rumble.stopAll();
        connection.remote = null;
        clearCommands(command => !isStop(command));
        connection.seqNum = 0;

        robot.state = RobotState.Unknown;
        robot.batteryLevel = 0;

        robotControl.timer.start = null;
        return;
    }

    if (tick % 5 === 0) {
        if (!!connection.remote) {
            const heartbeat = new Heartbeat();
            heartbeat.seqNum = ++connection.seqNum;
            heartbeat.timestamp = BigInt(Date.now()) * 1000000n;
            heartbeat.t0 = BigInt(Date.now());
            heartbeat.timezoneId = Intl.DateTimeFormat().resolvedOptions().timeZone || 'GMT';

            window.robocol.sendPacket(heartbeat.serialize().buffer, connection.remote);
        } else {
            window.robocol.sendPacket(discovery.buffer, '192.168.43.1');
            window.robocol.sendPacket(discovery.buffer, '192.168.49.1');
        }
    }

    if (connection.remote) processQueuedCommands();

    sendGamepads();
}

export function sendGamepads() {
    sendGamepad(connection.gamepad1, 1);
    sendGamepad(connection.gamepad2, 2);
}

function sendGamepad(slot: any, user: number) {
    if (!connection.remote || !slot.latestData) return;

    if (slot.index === -1) {
        if (slot.needsUpdate) slot.releasedAt = Date.now();
        else if (Date.now() - slot.releasedAt > 1000) return;

        slot.latestData = new Gamepad();
        slot.latestData.user = user;
        slot.latestData.id = GamepadID.Synthetic;
    }

    if (!slot.needsUpdate && tick % 2) return;

    slot.latestData.seqNum = ++connection.seqNum;
    slot.latestData.timestamp = BigInt(Date.now());

    window.robocol.sendPacket(slot.latestData.serialize().buffer, connection.remote);
    slot.needsUpdate = false;
}

export function sendCommand(name: string, extra?: any) {
    if (connection.remote) queueCommand(name, extra);
}

function queueCommand(name: string, extra?: any) {
    let command = new Command();

    command.timestamp = BigInt(Date.now());
    command.seqNum = ++connection.seqNum;
    command.name = name;
    command.extra = extra || '';

    console.log('%c -> ', 'background-color: hotpink; color: white', command);

    if (connection.remote) window.robocol.sendPacket(command.serialize().buffer as ArrayBuffer, connection.remote);
    connection.commandQueue.set(command, [1, Date.now()]);
}

function isStop(command: Command) {
    return command.name === Commands.InitOpMode && command.extra === DEFAULT_OP_MODE_NAME;
}

function clearCommands(match: (command: Command) => boolean) {
    for (let command of [...connection.commandQueue.keys()]) {
        if (match(command)) connection.commandQueue.delete(command);
    }
}

// Repeated until acked and the robot reports the stop OpMode: the SDK acks a command before processing it.
// A queued Init or Run is dropped, otherwise its retry would start the OpMode again.
export function stopOpMode() {
    robotControl.timer.start = null;

    clearCommands(command => !isStop(command) && (command.name === Commands.InitOpMode || command.name === Commands.RunOpMode));
    if (![...connection.commandQueue.keys()].some(isStop)) queueCommand(Commands.InitOpMode, DEFAULT_OP_MODE_NAME);
}

async function stopBeforeLeaving() {
    if (!connection.remote) return;
    stopOpMode();

    let end = Date.now() + 1000;
    while (connection.remote && Date.now() < end && [...connection.commandQueue.keys()].some(isStop)) await new Promise(done => setTimeout(done, 20));
}

export async function setActive(active: boolean) {
    if (!active) await stopBeforeLeaving();
    connection.active = active;
}

function processQueuedCommands() {
    let commandQueue = connection.commandQueue.entries();

    for (let [command, [attempts, lastSent]] of commandQueue) {
        if (Date.now() - lastSent < 100) continue;

        window.robocol.sendPacket(command.serialize().buffer as ArrayBuffer, connection.remote);
        connection.commandQueue.set(command, [++attempts, Date.now()]);

        if (attempts > 10 && !isStop(command)) connection.commandQueue.delete(command);
    }
}

function handle(packet: DeserializeResult, from: string) {
    if (packet instanceof PeerDiscovery && !connection.remote) {
        connection.overridden = packet.peerType === PeerType.NotConnectedDueToPreexistingConnection;
        if (packet.peerType !== PeerType.Peer) return;

        connection.remote = from;
        connection.seqNum = 0;
        connection.lastHeartbeat = Date.now();

        sendCommand(Commands.RequestActiveConfig);
        sendCommand(Commands.RequestConfigurations);
        sendCommand(Commands.RequestUserDeviceTypes);
        sendCommand(Commands.RequestOpModeList);
    }

    if (connection.remote !== from) return;

    if (packet instanceof Telemetry) handleTelemetry(packet);
    else if (packet instanceof Command) handleCommand(packet);
    else if (packet instanceof Heartbeat) {
        connection.lastHeartbeat = Date.now();
        robot.state = packet.robotState;
    }
}

function handleTelemetry(packet: Telemetry) {
    robot.state = packet.robotState;

    if (packet.tag === TELEMETRY_SYSTEM_ERROR_KEY || packet.tag === TELEMETRY_SYSTEM_WARNING_KEY || packet.tag === TELEMETRY_SYSTEM_NONE_KEY) {
        robot.systemTelemetry = packet;
        return;
    }

    if (packet.dataStrings.has(BATTERY_LEVEL_KEY)) {
        let batteryLevel = packet.dataStrings.get(BATTERY_LEVEL_KEY);
        robot.batteryLevel = batteryLevel === NO_VOLTAGE_SENSOR_KEY ? 0 : (parseFloat(batteryLevel) || 0);
    }

    // SDK sends standalone battery packets (tag == key) on every command; don't let them blank the user telemetry view
    if (packet.tag === BATTERY_LEVEL_KEY) return;

    robot.telemetry = packet;

    if (popouts.graphing && !popouts.graphing.closed) popouts.graphing.postMessage(packet);
    if (popouts.fieldView && !popouts.fieldView.closed) popouts.fieldView.postMessage(packet);
}

function handleCommand(packet: Command) {
    if (packet.acknowledged) { // incoming ACK
        for (let [command] of connection.commandQueue) {
            if (command.name !== packet.name || command.timestamp !== packet.timestamp) continue;
            if (isStop(command) && robot.activeOpMode !== DEFAULT_OP_MODE_NAME) break;

            connection.commandQueue.delete(command);
            break;
        }

        // configuration change ACK
        if (packet.name === Commands.SaveConfiguration || packet.name === Commands.ActivateConfig) {
            sendCommand(Commands.RestartRobot);
        }

        return;
    }

    console.log('%c <- ', 'background-color: orange; color: white', packet);

    let ack = new Command(); // outgoing ACK

    ack.timestamp = packet.timestamp;
    ack.seqNum = packet.seqNum;
    ack.name = packet.name;
    ack.acknowledged = true;

    window.robocol.sendPacket(ack.serialize().buffer as ArrayBuffer, connection.remote);

    let key = packet.name + packet.timestamp;
    if (handled.includes(key)) return;

    handled.push(key);
    if (handled.length > 32) handled.shift();

    switch (packet.name) {
        case Commands.NotifyOpModeList:
            robot.opModes = packet.extra;
            break;
        case Commands.NotifyInitOpMode:
            robot.activeOpMode = packet.extra;
            robot.opModeState = OpModeState.Init;

            if (robot.activeOpMode === DEFAULT_OP_MODE_NAME) {
                robotControl.timer.start = null;
                rumble.stopAll(); // never leave a continuous rumble running after stop
            }

            break;
        case Commands.NotifyRunOpMode:
            robot.activeOpMode = packet.extra;
            robot.opModeState = OpModeState.Looping;

            let opMode = robot.opModes.find(o => o.name === robot.activeOpMode);

            if (
                opMode?.flavor === 'AUTONOMOUS' && robotControl.timer.useAuto ||
                opMode?.flavor === 'TELEOP' && robotControl.timer.useTeleOp
            ) {
                robotControl.timer.start = Date.now();
                robotControl.timer.time = opMode.flavor === 'AUTONOMOUS' ? 30 : 120;
            }

            break;
        case Commands.RumbleEffect:
            let effect = parseRumbleEffect(packet.extra);
			rumbleLog('CMD_RUMBLE_EFFECT', JSON.stringify(packet.extra), effect ? `-> user ${effect.user}, ${effect.steps.length} step(s)` : '-> invalid');

            if (effect) rumble.play(effect);
            break;
        case Commands.ShowStacktrace:
            if (popouts.stackTrace && !popouts.stackTrace.closed) return;

            popouts.stackTrace = window.open(window.location.href + '?' + new URLSearchParams({
                stackTrace: packet.extra
            }).toString());
            break;
        case Commands.RequestConfigurationsResp:
            robot.configurations = packet.extra;
            break;
        case Commands.NotifyActiveConfiguration:
            robot.activeConfiguration = packet.extra;

            if (!robot.configurations.find(cfg => cfg.name === packet.extra.name)) {
                robot.configurations.push(packet.extra);
            }

            break;
        case Commands.NotifyUserDeviceList:
            let deviceList = {};

            for (let i = 0; i < packet.extra?.length; i++) {
                let device = packet.extra[i];
                deviceList[device.xmlTag] = device;
            }

            robot.deviceList = deviceList;
            break;
        case Commands.RequestParticularConfigurationResp:
            robot.onConfigurationResponse?.(packet.extra);
            break;
        case Commands.ScanResp:
            robot.onScanResponse?.(packet.extra);
            break;
        case Commands.DiscoverLynxModulesResp:
            robot.onModuleDiscoveryResponse?.(packet.extra);
            break;
    }
}

window.robocol.onPacket((raw, from) => {
    let packet = deserialize(new Uint8Array(raw));
    if (packet) handle(packet, from);
});

window.robocol.onClose(async () => {
    await stopBeforeLeaving();
    window.robocol.close();
});
