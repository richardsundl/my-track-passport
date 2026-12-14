export function createD2ReadinessBarrier({ loadTracks, initializeVisit } = {}) {
  if (typeof loadTracks !== "function" || typeof initializeVisit !== "function") throw new TypeError("Track and Visit initializers are required.");
  let initializationPromise = null;
  let retryPromise = null;
  let retryGeneration = 0;
  let tracks = Object.freeze({ status:"UNINITIALISED", value:null, error:null });
  let visit = Object.freeze({ status:"UNINITIALISED", value:null, error:null });
  const snapshot = () => Object.freeze({ tracks, visit, ready:tracks.status === "READY" && visit.status === "READY" });
  const runTrackLoad = async generation => {
    tracks = Object.freeze({ status:"LOADING", value:null, error:null });
    try {
      const value = await loadTracks();
      if (generation === retryGeneration) tracks = value === false
        ? Object.freeze({ status:"ERROR", value:false, error:new Error("Track Directory did not load.") })
        : Object.freeze({ status:"READY", value, error:null });
    } catch (error) {
      if (generation === retryGeneration) tracks = Object.freeze({ status:"ERROR", value:null, error });
    }
  };
  const runVisitLoad = async () => {
    visit = Object.freeze({ status:"LOADING", value:null, error:null });
    try {
      const value = await initializeVisit();
      visit = Object.freeze({ status:value?.status === "READY" ? "READY" : "ERROR", value, error:value?.status === "READY" ? null : value?.error || null });
    } catch (error) { visit = Object.freeze({ status:"ERROR", value:null, error }); }
  };
  return Object.freeze({
    initialize() {
      if (!initializationPromise) {
        const generation = retryGeneration;
        initializationPromise = Promise.all([runTrackLoad(generation), runVisitLoad()]).then(snapshot);
      }
      return initializationPromise;
    },
    retryTracks() {
      if (retryPromise) return retryPromise;
      if (tracks.status === "READY") return Promise.resolve(snapshot());
      const generation = ++retryGeneration;
      retryPromise = runTrackLoad(generation).then(snapshot).finally(() => { if (generation === retryGeneration) retryPromise = null; });
      return retryPromise;
    },
    updateVisitState(value) {
      if (!initializationPromise) throw new Error("The readiness barrier must be initialized before publishing a Visit state.");
      if (!value || !["LOADING", "READY", "ERROR"].includes(value.status)) throw new TypeError("A valid managed Visit state is required.");
      visit = Object.freeze({ status:value.status, value, error:value.status === "READY" ? null : value.error || null });
      return snapshot();
    },
    getState: snapshot
  });
}
