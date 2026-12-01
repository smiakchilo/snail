// Must be the first import of an entry point: libuv sizes its thread pool from this variable when the pool starts, on
// the first asynchronous file operation. The default of 4 threads caps parallel cache reads; 16 read a cold cache of
// small files about 1.7x faster on Windows. An explicitly set value wins
process.env['UV_THREADPOOL_SIZE'] ??= '16';
