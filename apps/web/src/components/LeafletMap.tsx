import { cn } from '@foodrescue/ui';
import L from 'leaflet';
import { useEffect, useRef } from 'react';

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  label: string;
  accent?: 'primary' | 'urgent' | 'critical' | 'selected';
}

interface LeafletMapProps {
  center: [number, number];
  zoom?: number;
  markers?: MapMarker[];
  radiusKm?: number;
  selectedId?: string | null;
  onSelectMarker?: (id: string) => void;
  onPickLocation?: (lat: number, lng: number) => void;
  ariaLabel?: string;
  className?: string;
}

const MARKER_COLORS: Record<NonNullable<MapMarker['accent']>, string> = {
  primary: '#2563EB',
  urgent: '#EA580C',
  critical: '#DC2626',
  selected: '#0F172A',
};

export function LeafletMap({
  center,
  zoom = 12,
  markers = [],
  radiusKm,
  selectedId,
  onSelectMarker,
  onPickLocation,
  ariaLabel = 'Interactive OpenStreetMap location view',
  className,
}: LeafletMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const pickCallbackRef = useRef(onPickLocation);
  const selectCallbackRef = useRef(onSelectMarker);

  pickCallbackRef.current = onPickLocation;
  selectCallbackRef.current = onSelectMarker;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const map = L.map(el, {
      center,
      zoom,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);

    map.on('click', (evt: L.LeafletMouseEvent) => {
      if (pickCallbackRef.current) {
        pickCallbackRef.current(
          Number(evt.latlng.lat.toFixed(6)),
          Number(evt.latlng.lng.toFixed(6)),
        );
      }
    });

    mapRef.current = map;
    layerGroupRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setView(center, zoom, { animate: false });
  }, [center[0], center[1], zoom]);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (radiusKm && radiusKm > 0) {
      L.circle(center, {
        radius: radiusKm * 1000,
        color: '#2563EB',
        weight: 1.5,
        fillColor: '#3B82F6',
        fillOpacity: 0.08,
      }).addTo(group);
    }

    for (const marker of markers) {
      const isSelected = selectedId === marker.id;
      const color = isSelected
        ? MARKER_COLORS.selected
        : MARKER_COLORS[marker.accent ?? 'primary'];

      const circle = L.circleMarker([marker.lat, marker.lng], {
        radius: isSelected ? 10 : 8,
        color: '#FFFFFF',
        weight: 2.5,
        fillColor: color,
        fillOpacity: 0.95,
      });

      const tooltipEl = document.createElement('span');
      tooltipEl.textContent = marker.label;
      circle.bindTooltip(tooltipEl, { direction: 'top', offset: [0, -8] });
      circle.on('click', () => {
        selectCallbackRef.current?.(marker.id);
      });
      circle.addTo(group);
    }
  }, [markers, selectedId, radiusKm, center[0], center[1]]);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={ariaLabel}
      className={cn(
        'h-72 w-full overflow-hidden rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]',
        className,
      )}
    />
  );
}
