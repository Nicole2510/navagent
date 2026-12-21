// Asks for the user's location once. Denial is a normal outcome: the app then asks for a starting point instead.
import { useCallback, useEffect, useState } from 'react';
import type { LatLng } from '../lib/types';

export type GeoStatus = 'locating' | 'granted' | 'denied' | 'unavailable';

export interface GeoPosition {
  location: LatLng;
  accuracyM: number;
}

// Current position (if allowed), the permission status, and a retry function
export function useGeolocation() {
  const [status, setStatus] = useState<GeoStatus>('locating');
  const [position, setPosition] = useState<GeoPosition | null>(null);

  const request = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setStatus('unavailable');
      return;
    }
    setStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setPosition({ location: { lat: p.coords.latitude, lng: p.coords.longitude }, accuracyM: p.coords.accuracy });
        setStatus('granted');
      },
      (err) => setStatus(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable'),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }, []);

  useEffect(() => request(), [request]);

  return { status, position, retry: request };
}
