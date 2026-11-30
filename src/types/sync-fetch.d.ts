// sync-fetch ships without type declarations. Only the surface used by Snail is described here.
declare module 'sync-fetch' {
    interface SyncResponse {
        readonly ok: boolean;
        readonly status: number;
        readonly statusText: string;
        readonly url: string;
        readonly headers: Headers;
        text(): string;
        json(): unknown;
    }

    interface SyncRequestInit {
        method?: string;
        headers?: Record<string, string>;
    }

    function syncFetch(url: string | URL, init?: SyncRequestInit): SyncResponse;
    export = syncFetch;
}
