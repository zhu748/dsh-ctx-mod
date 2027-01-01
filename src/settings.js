// A missing preference follows the current default. Never materialize it on
// read: a previously saved ratio (even an old default) remains explicit.
export const DEFAULT_THRESHOLD_RATIO=0.4;
export const DEFAULT_THRESHOLD_PERCENT=String(DEFAULT_THRESHOLD_RATIO*100)+'%';
