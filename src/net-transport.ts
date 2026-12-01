/**
 * How a GET request is sent: through the proxy, with a timeout and retries. Stateless: it knows nothing about the
 * session, the settings or the log, which is also what lets the worker thread behind `fetchBlocking` run this very
 * file (see the end of it). `net.ts` supplies the cookie and the proxy and reports the failures
 */
import { setTimeout as sleep } from 'node:timers/promises';
import {
    isMainThread,
    MessageChannel,
    parentPort,
    receiveMessageOnPort,
    Worker,
    workerData,
} from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import type { Response } from 'undici';
import type { SyncResponse } from './types.ts';
import { errorMessage } from './utils.ts';

const MAX_RETRY_DELAY_MS = 30000;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const WORKER_START_TIMEOUT_MS = 15000;
const WORKER_ROLE = 'snail-blocking-fetch';

/* --------------
   Async transport
   -------------- */

/**
 * How GET requests treat slow servers and transient failures
 */
export interface RequestPolicy {
    /**
     * A request that gets no complete response within this time fails (or is retried)
     */
    timeoutMs: number;
    /**
     * How many times a timeout, a network error, a 429 or a 5xx response is retried
     */
    retries: number;
    /**
     * The wait before the first retry; it doubles each time, plus a random jitter of up to half of it
     */
    baseDelayMs: number;
}

/**
 * The policy of the process. Internal: not a user setting
 */
export const requestPolicy: RequestPolicy = {
    timeoutMs: 60000,
    retries: 2,
    baseDelayMs: 500,
};

export interface FetchOptions {
    /**
     * The session cookie to send, if any
     */
    cookie: string | null;
    /**
     * The URL of an HTTP proxy to go through
     */
    proxy?: string | undefined;
    /**
     * Defaults to the policy of the process; a worker thread has its own copy, so it is passed to it explicitly
     */
    policy?: RequestPolicy;
    /**
     * Called before a retry is waited for
     */
    onRetry?: (delayMs: number, reason: string) => void;
}

export type FetchOutcome = { response: Response; failure?: undefined } | { response?: undefined; failure: string };

let sharedProxyAgent: { uri: string; agent: ProxyAgent } | undefined;

/**
 * One agent per proxy, so that connections to the proxy are pooled and reused instead of opened per request
 *
 * @param uri - The proxy URL
 * @returns The shared agent
 */
export function proxyAgent(uri: string): ProxyAgent {
    if (sharedProxyAgent?.uri !== uri) {
        sharedProxyAgent = { uri, agent: new ProxyAgent({ uri }) };
    }
    return sharedProxyAgent.agent;
}

/**
 * Sends a GET request. A timeout, a network error, a 429 or a 5xx response is retried according to the policy.
 * The signal that enforces the timeout stays active while the body is read
 *
 * @param url - The absolute URL
 * @param options - Cookie, proxy and policy
 * @returns The response of the last attempt (its status may still be an error), or the reason why no response arrived
 */
export async function fetchWithPolicy(url: string, options: FetchOptions): Promise<FetchOutcome> {
    const policy = options.policy ?? requestPolicy;
    for (let attempt = 0; ; attempt++) {
        const requestArgs: NonNullable<Parameters<typeof undiciFetch>[1]> = {
            method: 'GET',
            headers: options.cookie ? { Cookie: options.cookie } : {},
            signal: AbortSignal.timeout(policy.timeoutMs),
        };
        if (options.proxy) {
            requestArgs.dispatcher = proxyAgent(options.proxy);
        }
        let response: Response | undefined;
        let failure: string | undefined;
        try {
            response = await undiciFetch(url, requestArgs);
        } catch (e) {
            failure = describeFailure(e, policy);
        }
        const transient = response ? RETRYABLE_STATUSES.has(response.status) : true;
        if (!transient || attempt >= policy.retries) {
            return response ? { response } : { failure: failure ?? 'No response' };
        }
        const delay = retryDelay(attempt, response, policy);
        options.onRetry?.(delay, response ? `status ${response.status}` : (failure ?? 'No response'));
        await response?.body?.cancel();
        await sleep(delay);
    }
}

function describeFailure(failure: unknown, policy: RequestPolicy): string {
    if (failure instanceof Error && failure.name === 'TimeoutError') {
        return `no complete response within ${policy.timeoutMs / 1000} s`;
    }
    return errorMessage(failure);
}

/**
 * Waits for the server's `Retry-After` (seconds) when it gives one, otherwise backs off exponentially with jitter
 */
function retryDelay(attempt: number, response: Response | undefined, policy: RequestPolicy): number {
    const retryAfter = Number(response?.headers.get('retry-after'));
    if (response?.headers.has('retry-after') && Number.isFinite(retryAfter) && retryAfter >= 0) {
        return Math.min(retryAfter * 1000, MAX_RETRY_DELAY_MS);
    }
    const base = policy.baseDelayMs * 2 ** attempt;
    return Math.min(base + Math.floor(Math.random() * (base / 2)), MAX_RETRY_DELAY_MS);
}

/* ------------------------------------------
   Blocking transport (a worker thread runs it)
   ------------------------------------------ */

export type BlockingOutcome =
    { response: SyncResponse; failure?: undefined } | { response?: undefined; failure: string };

/**
 * Shared memory between the calling thread and the worker, passed as `workerData`: index 0 is raised when a reply
 * is on its port, index 1 once when the worker has started
 */
interface WorkerData {
    role: typeof WORKER_ROLE;
    signal: Int32Array;
}

/**
 * What the calling thread sends for each request; the reply goes to `port`
 */
interface WorkerRequest {
    url: string;
    cookie: string | null;
    proxy: string | undefined;
    policy: RequestPolicy;
    port: MessagePort;
}

type WorkerReply =
    | { failure: string }
    | {
          failure?: undefined;
          status: number;
          statusText: string;
          url: string;
          redirected: boolean;
          headers: Array<[string, string]>;
          body: ArrayBuffer;
      };

let worker: { thread: Worker; signal: Int32Array } | undefined;
let workerFailure: string | undefined;

/**
 * Sends a GET request like `fetchWithPolicy` does, but waits for the answer without returning to the event loop:
 * the request runs on a worker thread while this thread blocks on shared memory. Nothing else in the process
 * advances meanwhile. Not for use against a server in the same process, which could never answer
 *
 * @param url - The absolute URL
 * @param options - Cookie and proxy; the policy of the process applies
 * @returns The complete response (its body is read), or the reason why no response arrived
 */
export function fetchBlocking(url: string, options: Pick<FetchOptions, 'cookie' | 'proxy'>): BlockingOutcome {
    const started = startWorker();
    if (!started) {
        return { failure: `the background thread for synchronous requests is not available (${workerFailure})` };
    }
    const { thread, signal } = started;
    const policy = { ...requestPolicy };
    const { port1, port2 } = new MessageChannel();
    const request: WorkerRequest = { url, cookie: options.cookie, proxy: options.proxy, policy, port: port2 };
    Atomics.store(signal, 0, 0);
    thread.postMessage(request, [port2]);
    const longestRun = (policy.timeoutMs + MAX_RETRY_DELAY_MS) * (policy.retries + 1) + 5000;
    const waited = Atomics.wait(signal, 0, 0, longestRun);
    const reply = receiveMessageOnPort(port1)?.message as WorkerReply | undefined;
    port1.close();
    if (waited === 'timed-out' || !reply) {
        void thread.terminate();
        forgetWorker(thread);
        return { failure: 'no answer from the background thread for synchronous requests' };
    }
    if (reply.failure !== undefined) {
        return { failure: reply.failure };
    }
    const body = Buffer.from(reply.body);
    return {
        response: {
            ok: reply.status >= 200 && reply.status < 300,
            status: reply.status,
            statusText: reply.statusText,
            url: reply.url,
            redirected: reply.redirected,
            headers: new Headers(reply.headers),
            text: () => body.toString('utf8'),
            json: () => JSON.parse(body.toString('utf8')) as unknown,
            arrayBuffer: () => reply.body.slice(0),
        },
    };
}

/**
 * Starts the worker thread, once, and waits until it is running. A thread that fails to start is not tried again:
 * every later call would wait for the same timeout
 */
function startWorker(): { thread: Worker; signal: Int32Array } | undefined {
    if (worker) {
        return worker;
    }
    if (workerFailure !== undefined) {
        return undefined;
    }
    const signal = new Int32Array(new SharedArrayBuffer(8));
    const data: WorkerData = { role: WORKER_ROLE, signal };
    // The worker runs this same file (see the end of it)
    const thread = new Worker(new URL('./net-transport.ts', import.meta.url), { workerData: data });
    // The thread must not keep the process alive, and a dead one is replaced by the next call
    thread.unref();
    thread.on('error', (e) => {
        // An error before the thread was registered is a startup failure; it is reported when it arrives
        if (worker?.thread !== thread) {
            workerFailure = errorMessage(e);
        }
        forgetWorker(thread);
    });
    thread.on('exit', () => forgetWorker(thread));
    if (Atomics.wait(signal, 1, 0, WORKER_START_TIMEOUT_MS) === 'timed-out') {
        workerFailure = `it did not start within ${WORKER_START_TIMEOUT_MS / 1000} s`;
        void thread.terminate();
        return undefined;
    }
    worker = { thread, signal };
    return worker;
}

function forgetWorker(thread: Worker): void {
    if (worker?.thread === thread) {
        worker = undefined;
    }
}

/**
 * The worker's side: performs each request with `fetchWithPolicy`, reads the body, and answers through the port
 */
async function answer(request: WorkerRequest, signal: Int32Array): Promise<void> {
    let reply: WorkerReply;
    try {
        const outcome = await fetchWithPolicy(request.url, {
            cookie: request.cookie,
            proxy: request.proxy,
            policy: request.policy,
        });
        if (outcome.failure !== undefined) {
            reply = { failure: outcome.failure };
        } else {
            const response = outcome.response;
            reply = {
                status: response.status,
                statusText: response.statusText,
                url: response.url,
                redirected: response.redirected,
                headers: [...response.headers],
                body: await response.arrayBuffer(),
            };
        }
    } catch (e) {
        reply = { failure: describeFailure(e, request.policy) };
    }
    request.port.postMessage(reply, 'body' in reply ? [reply.body] : []);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
}

// Loaded as a worker thread, this file serves the requests of `fetchBlocking`; anywhere else it only exports
if (!isMainThread && (workerData as Partial<WorkerData> | null)?.role === WORKER_ROLE) {
    const { signal } = workerData as WorkerData;
    parentPort?.on('message', (request: WorkerRequest) => {
        void answer(request, signal);
    });
    Atomics.store(signal, 1, 1);
    Atomics.notify(signal, 1);
}
