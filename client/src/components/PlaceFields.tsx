import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { KnownPlaces } from "@shared/places";
import { placeKey } from "@shared/places";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PLACES_KEY } from "@/lib/captureQueries";
import { findContainer, matchesText, nearDuplicate, NO_KNOWN_PLACES } from "@/lib/collections";

export interface Place {
  location: string;
  container: string;
}

/** Location and container ID, each suggesting what was entered before. Anything new can still be typed. */
export function PlaceFields<P extends Place>(props: {
  place: P;
  onPlace: (place: P) => void;
  disabled: boolean;
  locationOptional?: boolean;
  /** What a saved entry said before this edit, which is not worth suggesting back */
  before?: Place;
}) {
  const { place, onPlace, disabled, locationOptional, before } = props;
  const { data: known = NO_KNOWN_PLACES } = useQuery<KnownPlaces>({ queryKey: PLACES_KEY });
  /** A location filled in from a container, which another container may replace */
  const [filled, setFilled] = useState<string | null>(null);

  const pickContainer = (id: string) => {
    const last = findContainer(known, id)?.location ?? null;
    const replaceable = !place.location.trim() || place.location === filled;
    if (last && replaceable) setFilled(last);
    onPlace({ ...place, container: id, ...(last && replaceable ? { location: last } : {}) });
  };

  const containerIds = known.containers.map((container) => container.id);
  const isBefore = (text: string, key: keyof Place) => Boolean(before && placeKey(before[key]) === placeKey(text));
  const sameLocation = nearDuplicate(place.location, known.locations.filter((location) => !isBefore(location, "location")));
  const sameContainer = nearDuplicate(place.container, containerIds.filter((id) => !isBefore(id, "container")));
  const lastLocation = findContainer(known, place.container)?.location;
  const moved = lastLocation && !isBefore(lastLocation, "location") && placeKey(lastLocation) !== placeKey(place.location) ? lastLocation : null;

  return (
    <>
      <div className="space-y-1">
        <SuggestInput
          id="location"
          label={locationOptional ? "Location (optional)" : "Location"}
          placeholder="Lake Street / Living room / Shelf 1"
          maxLength={120}
          value={place.location}
          options={known.locations}
          disabled={disabled}
          onChange={(location) => onPlace({ ...place, location })}
          onPick={(location) => onPlace({ ...place, location })}
        />
        {sameLocation && (
          <Hint text={`Already saved as “${sameLocation}”.`} action="Use that" onUse={() => onPlace({ ...place, location: sameLocation })} testId="hint-location" />
        )}
        {place.container && filled && place.location === filled && (
          <p className="text-xs text-muted-foreground" data-testid="text-location-filled">
            Where {place.container} was last. Change it if it has moved.
          </p>
        )}
      </div>
      <div className="space-y-1">
        <SuggestInput
          id="container"
          label="Container ID (optional)"
          placeholder="e.g. BIN-014"
          maxLength={60}
          value={place.container}
          options={containerIds}
          disabled={disabled}
          onChange={(container) => onPlace({ ...place, container })}
          onPick={pickContainer}
        />
        {sameContainer && (
          <Hint text={`Already saved as “${sameContainer}”.`} action="Use that" onUse={() => pickContainer(sameContainer)} testId="hint-container" />
        )}
        {moved && (
          <Hint text={`${place.container} was last in ${moved}.`} action="Use that location" onUse={() => onPlace({ ...place, location: moved })} testId="hint-moved" />
        )}
      </div>
    </>
  );
}

function Hint({ text, action, onUse, testId }: { text: string; action: string; onUse: () => void; testId: string }) {
  return (
    <p className="text-sm text-muted-foreground" data-testid={testId}>
      {text}{" "}
      <button type="button" className="py-1 font-medium text-primary underline" onClick={onUse}>
        {action}
      </button>
    </p>
  );
}

const SHOWN = 5;

function SuggestInput(props: {
  id: string;
  label: string;
  placeholder: string;
  maxLength: number;
  value: string;
  /** Most recent first */
  options: string[];
  disabled: boolean;
  onChange: (value: string) => void;
  onPick: (value: string) => void;
}) {
  const { id, label, placeholder, maxLength, value, options, disabled, onChange, onPick } = props;
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const matches = options.filter((option) => placeKey(option) !== placeKey(value) && matchesText(option, value)).slice(0, SHOWN);
  const showing = open && matches.length > 0;

  useEffect(() => {
    if (showing) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [showing]);

  return (
    <div className="relative space-y-1">
      <Label htmlFor={`place-${id}`}>{label}</Label>
      <Input
        id={`place-${id}`}
        className="text-base"
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete="off"
        role="combobox"
        aria-expanded={showing}
        aria-controls={`place-${id}-options`}
        value={value}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setOpen(true);
          onChange(event.target.value);
        }}
        data-testid={`input-${id}`}
      />
      {showing && (
        <ul
          ref={list}
          id={`place-${id}-options`}
          role="listbox"
          aria-label={`Saved: ${label}`}
          className="absolute inset-x-0 z-10 overflow-hidden rounded-md border bg-popover shadow-md"
          data-testid={`suggestions-${id}`}
        >
          {matches.map((option) => (
            <li
              key={option}
              role="option"
              aria-selected={false}
              className="cursor-pointer break-words border-b px-3 py-2.5 text-sm last:border-0 hover:bg-muted"
              // Keeps the keyboard and focus in the field, ready to change just the last part
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onPick(option);
                setOpen(false);
              }}
            >
              {option}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
