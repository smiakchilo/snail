import { isMainThread, MessageChannel, receiveMessageOnPort, Worker, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import * as log from './log/log.ts';
import { forwardConsoleMessages } from './log/console-sink.ts';
import type { ConsoleLevel } from './log/console-sink.ts';
import type { Capabilities, Settings } from './types.ts';
import { errorMessage } from './utils.ts';

const ROLE = 'snail-auth';
const START_TIMEOUT_MS = 15000;
const AUTH_TIMEOUT_MS = 30 * 60 * 1000;

export type AuthResult =
    { capabilities: Capabilities; cookie: string | null; ssoSession: boolean } | { failure: string };

/**
 * A console message of the worker, printed by the main thread so that it does not land in the middle of its progress line
 */
interface WorkerLog {
    log: { level: ConsoleLevel; args: string[] };
}

interface WorkerData {
    role: typeof ROLE;
    settings: Settings;
    signal: Int32Array;
    port: MessagePort;
}

/**
 * Starts one authentication operation that can be awaited by both asynchronous and blocking callers
 */
export function startAuthentication(settings: Settings): {
    wait: () => Promise<AuthResult>;
    waitSync: () => AuthResult;
} {
    const signal = new Int32Array(new SharedArrayBuffer(8));
    const { port1, port2 } = new MessageChannel();
    const data: WorkerData = { role: ROLE, settings, signal, port: port2 };
    const worker = new Worker(new URL('./net-auth-worker.ts', import.meta.url), {
        workerData: data,
        transferList: [port2],
    });
    worker.unref();
    let result: AuthResult | undefined;
    let resolveResult: (value: AuthResult) => void = () => {};
    const pending = new Promise<AuthResult>((resolve) => {
        resolveResult = resolve;
    });
    const finish = (value: AuthResult): AuthResult => {
        if (!result) {
            result = value;
            port1.close();
            resolveResult(value);
        }
        return result;
    };
    // Prints the worker's console messages and returns its result, if the messages hold it
    const receive = (message: AuthResult | WorkerLog): AuthResult | undefined => {
        if ('log' in message) {
            log[message.log.level](...message.log.args);
            return undefined;
        }
        return message;
    };
    const drain = (): AuthResult | undefined => {
        let reply: AuthResult | undefined;
        for (let next = receiveMessageOnPort(port1); next; next = receiveMessageOnPort(port1)) {
            reply = receive(next.message as AuthResult | WorkerLog) ?? reply;
        }
        return reply;
    };
    port1.on('message', (message: AuthResult | WorkerLog) => {
        const value = receive(message);
        if (value) {
            finish(value);
        }
    });
    worker.on('error', (error) => finish({ failure: errorMessage(error) }));
    worker.on('exit', (code) => {
        if (!result) {
            finish(drain() ?? { failure: `Authentication worker exited without a result (code ${code})` });
        }
    });

    return {
        wait: () => pending,
        waitSync: () => {
            if (result) {
                return result;
            }
            if (Atomics.wait(signal, 1, 0, START_TIMEOUT_MS) === 'timed-out') {
                void worker.terminate();
                return finish({ failure: 'Authentication worker did not start' });
            }
            if (Atomics.wait(signal, 0, 0, AUTH_TIMEOUT_MS) === 'timed-out') {
                void worker.terminate();
                return finish({ failure: 'Authentication worker did not finish in time' });
            }
            return finish(drain() ?? { failure: 'Authentication worker returned no result' });
        },
    };
}

if (!isMainThread && (workerData as Partial<WorkerData> | null)?.role === ROLE) {
    const { settings, signal, port } = workerData as WorkerData;
    forwardConsoleMessages((level, args) => port.postMessage({ log: { level, args } } satisfies WorkerLog));
    Atomics.store(signal, 1, 1);
    Atomics.notify(signal, 1);
    void (async () => {
        let result: AuthResult;
        try {
            const { AuthSession } = await import('./net-sso.ts');
            const session = new AuthSession(() => settings);
            const authenticated = await session.authenticate();
            result = { capabilities: { authenticated }, ...session.sessionState() };
        } catch (error) {
            result = { failure: errorMessage(error) };
        }
        port.postMessage(result);
        Atomics.store(signal, 0, 1);
        Atomics.notify(signal, 0);
        port.close();
    })();
}
