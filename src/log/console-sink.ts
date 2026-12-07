export type ConsoleLevel = 'debug' | 'error' | 'info' | 'warn';

type Forwarder = (level: ConsoleLevel, args: string[]) => void;

let forwarder: Forwarder | undefined;

/**
 * Makes this thread hand its console messages to `send` instead of writing them. A worker thread uses it so that its
 * messages are printed by the thread that owns the terminal and its progress line
 */
export function forwardConsoleMessages(send: Forwarder): void {
    forwarder = send;
}

/**
 * Hands a message to the forwarder; `false` when this thread prints its own messages
 */
export function forwarded(level: ConsoleLevel, args: unknown[]): boolean {
    if (!forwarder) {
        return false;
    }
    forwarder(
        level,
        args.map((arg) => String(arg)),
    );
    return true;
}
