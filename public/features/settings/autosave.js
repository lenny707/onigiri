const SAVE_DELAY = 800;
const RETRY_DELAY = 3000;

export function createAutosave({ send, onSaving, onSaved, onFailed }) {
  let dirty = false;
  let saving = false;
  let timer;

  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }

  async function flush() {
    clearTimeout(timer);
    if (!dirty || saving) return;
    saving = true;
    dirty = false;
    onSaving();
    let next = null;
    try {
      await send();
      if (dirty) next = SAVE_DELAY;
      onSaved({ upToDate: !dirty });
    } catch (err) {
      const willRetry = !err.status || err.status >= 500;
      if (dirty) next = SAVE_DELAY;
      if (willRetry) next = RETRY_DELAY;
      dirty = true;
      onFailed(err, { willRetry });
    } finally {
      saving = false;
      if (next !== null) schedule(next);
    }
  }

  return {
    flush,
    pending: () => dirty || saving,
    edited() {
      dirty = true;
      schedule(SAVE_DELAY);
    },
    reset() {
      clearTimeout(timer);
      dirty = false;
    },
  };
}
