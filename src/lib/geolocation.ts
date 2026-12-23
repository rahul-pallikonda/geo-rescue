export interface GeoFix {
  lat: number;
  lng: number;
  accuracyMeters: number;
  isCoarse: boolean;
  timestamp: number;
}

export interface AcquireGeoOptions {
  /** Maximum total time to wait for a high-accuracy GPS lock (ms). */
  maxWaitMs?: number;
  /** Stop early as soon as accuracy is at or below this threshold (meters). */
  desiredAccuracyMeters?: number;
  /** Extra time to wait after a coarse fix for a better GPS satellite reading (ms). */
  refineWindowMs?: number;
  /** Optional progress callback as fixes arrive. */
  onProgress?: (fix: GeoFix) => void;
}

function toGeoFix(pos: GeolocationPosition): GeoFix {
  const accuracyMeters = Math.round(pos.coords.accuracy || 0);
  return {
    lat: Number(pos.coords.latitude.toFixed(6)),
    lng: Number(pos.coords.longitude.toFixed(6)),
    accuracyMeters,
    isCoarse: accuracyMeters > 500,
    timestamp: Date.now(),
  };
}

/**
 * Acquires the most accurate available device coordinates using `watchPosition`
 * so phones can refine past initial cell/IP fixes to a true GPS lock.
 */
export function acquireAccuratePosition(
  options: AcquireGeoOptions = {}
): Promise<GeoFix> {
  const maxWaitMs = options.maxWaitMs ?? 10_000;
  const desiredAccuracyMeters = options.desiredAccuracyMeters ?? 50;
  const refineWindowMs = options.refineWindowMs ?? 3_500;

  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      reject(new Error("Geolocation is not supported in this browser."));
      return;
    }

    let settled = false;
    let bestFix: GeoFix | null = null;
    let watchId: number | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;
    let refineTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (maxTimer !== null) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
      if (refineTimer !== null) {
        clearTimeout(refineTimer);
        refineTimer = null;
      }
    };

    const finishSuccess = (fix: GeoFix) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(fix);
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const fallbackNetworkFix = (reason: string) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => finishSuccess(toGeoFix(pos)),
        (err) => finishError(new Error(err.message || reason)),
        { enableHighAccuracy: false, timeout: 4_500, maximumAge: 60_000 }
      );
    };

    maxTimer = setTimeout(() => {
      if (bestFix) {
        finishSuccess(bestFix);
      } else {
        cleanup();
        fallbackNetworkFix("GPS timed out");
      }
    }, maxWaitMs);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const fix = toGeoFix(pos);
        if (!bestFix || fix.accuracyMeters <= bestFix.accuracyMeters) {
          bestFix = fix;
          options.onProgress?.(fix);
        }

        if (fix.accuracyMeters <= desiredAccuracyMeters) {
          finishSuccess(bestFix);
          return;
        }

        if (refineTimer === null) {
          refineTimer = setTimeout(() => {
            if (bestFix) {
              finishSuccess(bestFix);
            }
          }, refineWindowMs);
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          finishError(new Error(err.message || "Location permission denied"));
          return;
        }
        if (bestFix) {
          finishSuccess(bestFix);
        } else {
          cleanup();
          fallbackNetworkFix(err.message || "GPS unavailable");
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: maxWaitMs,
      }
    );
  });
}
