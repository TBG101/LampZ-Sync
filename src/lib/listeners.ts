import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type AudioLevels = {
    bass: number;
    mid: number;
    treble: number;
    level: number;
};

async function startConnectionListen(onValue: (event: boolean) => void): Promise<UnlistenFn> {
    return await listen<boolean>('lamp-connection', (event) => {
        onValue(event.payload);
    });
}

async function startAudioLevelsListen(onLevels: (levels: AudioLevels) => void): Promise<UnlistenFn> {
    return await listen<AudioLevels>('audio-levels', (event) => {
        onLevels(event.payload);
    });
}

export { startAudioLevelsListen, startConnectionListen };

