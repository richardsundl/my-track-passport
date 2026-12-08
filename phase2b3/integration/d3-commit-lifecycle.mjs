const COMMIT_STATES = new Set(["NOT_COMMITTED", "COMMITTED", "UNKNOWN"]);

function safeCall(callback, ...args) {
  if (typeof callback !== "function") return;
  try { callback(...args); } catch { /* Keep the operation's original result. */ }
}

/**
 * Owns the UI-side lifecycle around one real Service command. It deliberately
 * keeps persistence and post-commit rendering in separate exception domains.
 */
export function createD3CommitLifecycle({ api, getControls, onFailure, onUiFailure } = {}) {
  if (!api || typeof api.canMutate !== "function" || typeof getControls !== "function") {
    throw new TypeError("The commit lifecycle requires a UI API and a control provider.");
  }
  let active = null;
  let committed = false;
  let paused = false;
  let uiFailed = false;

  function snapshotControls() {
    return [...getControls()].map(control => ({ control, disabled: Boolean(control.disabled) }));
  }
  function restoreControls(snapshot) {
    const canContinue = !uiFailed && !paused && api.canMutate();
    for (const item of snapshot) item.control.disabled = canContinue ? item.disabled : true;
  }
  function markUncertain(error, commitState) {
    paused = true;
    if (typeof api.markCommitReviewRequired === "function") api.markCommitReviewRequired(error, commitState);
  }

  async function run({ submit, afterCommit } = {}) {
    if (committed) return Object.freeze({ lifecycle: "ALREADY_COMMITTED", commitState: "COMMITTED" });
    if (paused) return Object.freeze({ lifecycle: committed ? "COMMITTED_BLOCKED" : "PAUSED", commitState: committed ? "COMMITTED" : "UNKNOWN" });
    if (active) return active;
    if (typeof submit !== "function" || typeof afterCommit !== "function") throw new TypeError("Submit and post-commit handlers are required.");

    const controls = snapshotControls();
    for (const { control } of controls) control.disabled = true;
    const task = Promise.resolve().then(async () => {
      let result;
      try {
        result = await submit();
      } catch (error) {
        const supplied = error?.commitState;
        const state = COMMIT_STATES.has(supplied) ? supplied : "UNKNOWN";
        if (state !== "NOT_COMMITTED") {
          if (state === "COMMITTED") committed = true;
          markUncertain(error, state);
        }
        safeCall(onFailure, error, state);
        return Object.freeze({ lifecycle: state, commitState: state, error });
      }

      const supplied = result?.commitState;
      const state = COMMIT_STATES.has(supplied) ? supplied : "UNKNOWN";
      if (state !== "COMMITTED" || result?.cachePublished !== true) {
        if (state !== "NOT_COMMITTED") {
          committed = state === "COMMITTED";
          const error = result instanceof Error ? result : Object.assign(new Error("The operation result does not confirm a committed, current Cache."), { code: "COMMIT_RESULT_UNCONFIRMED", commitState: state });
          markUncertain(error, state);
          safeCall(onFailure, error, state);
        } else {
          const error = result instanceof Error ? result : Object.assign(new Error("The operation was not committed."), { code: result?.code || "NOT_COMMITTED", commitState: state });
          safeCall(onFailure, error, state);
        }
        return Object.freeze({ lifecycle: state, commitState: state, result });
      }

      // Once persistence and Cache publication are confirmed, the old form
      // can never submit this committed command again, even if rendering fails.
      committed = true;
      try {
        await afterCommit(result);
        return Object.freeze({ lifecycle: "COMMITTED", commitState: "COMMITTED", result });
      } catch (error) {
        uiFailed = true;
        paused = true;
        if (typeof api.markUiRenderingFailure === "function") api.markUiRenderingFailure(error);
        safeCall(onUiFailure, error, result);
        return Object.freeze({ lifecycle: "COMMITTED_UI_FAILED", commitState: "COMMITTED", error, result });
      }
    });
    active = task;
    try { return await task; }
    finally {
      if (active === task) active = null;
      try { restoreControls(controls); }
      catch (error) {
        if (committed) {
          uiFailed = true;
          paused = true;
          if (typeof api.markUiRenderingFailure === "function") api.markUiRenderingFailure(error);
          safeCall(onUiFailure, error, null);
        } else {
          safeCall(onFailure, error, "NOT_COMMITTED");
        }
      }
    }
  }

  return Object.freeze({
    run,
    isBusyOrClosed: () => active !== null || committed || paused,
    isCommitted: () => committed,
    isPaused: () => paused
  });
}
