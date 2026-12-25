// Only the final disk checkpoint may resume automatically. A manual retry
// can take ownership before a queued save notification is delivered.
export function retryAfterSave(waitingFor, finish) {
  if (waitingFor() !== 'save') return;
  queueMicrotask(() => {
    if (waitingFor() === 'save') finish();
  });
}

export function closeQuestion(hasCreator) {
  return {
    type: 'question',
    buttons: ['继续处理', '停止任务并退出', ...(hasCreator ? ['仅取消博主任务'] : [])],
    defaultId: 0, cancelId: 0,
    message: '仍有任务正在处理，是否退出？',
    detail: (hasCreator ? '仅取消博主任务会保留已读取的清单，不影响其他任务。\n' : '') +
      '退出会停止正在处理的任务，暂停下载并保存进度。'
  };
}

// Start each independent close immediately. In particular, a slow CLI or
// browser teardown must not delay cancelling identification or pausing downloads.
// The video workflow owns drafts and transcriptions, so preserve that order.
export async function stopWorkers({
  agentServer, parseController, creators, queue, videoWorkflow, contentStudio, transcriptions, others
}, failed = service => console.warn('风沙退出时未能完整关闭组件', service?.constructor?.name)) {
  async function stop(service) {
    try { await service?.close(); }
    catch { failed(service); }
  }
  parseController?.abort();
  await Promise.all([
    stop(agentServer), stop(creators), stop(queue), ...others.map(stop),
    (async () => {
      await stop(videoWorkflow);
      await stop(contentStudio);
      await stop(transcriptions);
    })()
  ]);
}
