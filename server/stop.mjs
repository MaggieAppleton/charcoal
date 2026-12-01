export const runStopKey = id => `run-stopped:${id}`

export async function awaitUnlessStopped(task, signal) {
  let stop
  const stopped = new Promise((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, {once:true})
  })
  try {
    const result = await Promise.race([stopped, task])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
