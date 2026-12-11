let completionModulePromise;
let completionFn = null;

export function loadEditorCompletion() {
  if (completionFn) return Promise.resolve(completionFn);
  completionModulePromise ??= import("./editor-completion.js")
    .then((mod) => {
      completionFn = mod.editorCompletion;
      return completionFn;
    })
    .catch((err) => {
      completionModulePromise = undefined;
      throw err;
    });
  return completionModulePromise;
}

export function getLoadedCompletion() {
  return completionFn;
}
