/**
 * @typedef {import('./model').ImageBatch} ImageBatch
 * @typedef {import('./model').Workspace} Workspace
 */

/** @param {Workspace | null | undefined} workspace */
export function imageBatches(workspace) {
  const earlier = workspace?.earlierSubmissions ?? []
  return workspace?.pendingSubmission ? [...earlier, workspace.pendingSubmission] : earlier
}

/**
 * @param {Workspace} workspace
 * @param {ImageBatch[]} batches In original acceptance order.
 */
export function withImageBatches(workspace, batches) {
  return {
    ...workspace,
    pendingSubmission:batches.at(-1),
    earlierSubmissions:batches.length>1 ? batches.slice(0,-1) : undefined,
  }
}
