import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, Images, Loader2, Plus, Sparkles, X } from "lucide-react";
import { joinPlace, type KnownPlaces } from "@shared/places";
import type { Collection } from "@shared/schema";
import { PlaceFields } from "@/components/PlaceFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { invalidateCaptureQueries, PLACES_KEY, type CreatedItem } from "@/lib/captureQueries";
import { NO_KNOWN_PLACES, savedSpelling } from "@/lib/collections";
import { MAX_PHOTO_MB, MAX_VIEWS, PHOTO_TYPES, sortPhotos } from "@/lib/photoFiles";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { createItemMultiUploadFormData } from "@/lib/uploadService";
import { cn } from "@/lib/utils";

type Kind = "space" | "item";
const KINDS: Array<{ kind: Kind; title: string; detail: string }> = [
  { kind: "space", title: "A space or collection", detail: "A shelf, box or room, kept together" },
  { kind: "item", title: "An individual item", detail: "One object, with close-ups of labels" },
];
const NO_DETAILS = { location: "", container: "", description: "" };
/** Set by the earlier "Quick" switch, whose meaning is unchanged: save items without AI */
const SKIP_AI_KEY = "quickCapture";

interface AddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A collection was saved, and the owner asked to identify what is in it */
  onIdentify: (collectionId: string) => void;
  onSortLater: () => void;
}

/** The one way to add things: photograph a space as a collection, or one item, from up to four views */
export function AddDialog({ open, onOpenChange, onIdentify, onSortLater }: AddDialogProps) {
  const { toast } = useToast();
  const [kind, setKind] = useState<Kind>("space");
  const [files, setFiles] = useState<File[]>([]);
  const [details, setDetails] = useState(NO_DETAILS);
  const [showDescription, setShowDescription] = useState(false);
  const [showItemPlace, setShowItemPlace] = useState(false);
  const [identifyItem, setIdentifyItem] = useState(() => localStorage.getItem(SKIP_AI_KEY) !== "true");
  const [busy, setBusy] = useState<string | null>(null);
  const { data: known = NO_KNOWN_PLACES } = useQuery<KnownPlaces>({ queryKey: PLACES_KEY });

  const place = {
    location: savedSpelling(details.location, known.locations),
    container: savedSpelling(details.container, known.containers.map((container) => container.id)),
  };

  const finish = () => {
    setKind("space");
    setFiles([]);
    setDetails(NO_DETAILS);
    setShowDescription(false);
    setShowItemPlace(false);
    onOpenChange(false);
  };

  const saveCollection = async (identify: boolean) => {
    setBusy("Saving…");
    try {
      const form = new FormData();
      files.forEach((file) => form.append("photos", file));
      Object.entries({ ...place, description: details.description.trim() }).forEach(([key, value]) => value && form.append(key, value));
      const saved: Collection = await (await apiRequest("POST", "/api/collections", form)).json();
      await invalidateCaptureQueries();
      finish();
      if (identify) onIdentify(saved.id);
      // Out of the way before the next shelf
      else toast({ title: "Collection saved", description: joinPlace(saved), duration: 2500 });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const saveItem = async () => {
    setBusy(identifyItem ? "Saving and identifying…" : "Saving…");
    try {
      const form = createItemMultiUploadFormData(files, files.map((file) => file.name));
      const location = joinPlace(place);
      if (location) form.append("location", location);
      if (!identifyItem) form.append("skipAI", "true");
      const item: CreatedItem = await (await apiRequest("POST", "/api/items", form)).json();
      await invalidateCaptureQueries();
      finish();
      if (identifyItem && item._aiWarning) {
        toast({ title: "Item saved, but not identified", description: item._aiWarning, variant: "destructive" });
      } else {
        toast({ title: "Item saved", description: identifyItem ? item.name : "Tap Identify on it whenever you like.", duration: 2500 });
      }
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const fail = (error: unknown) =>
    toast({ title: "Could not save", description: apiErrorMessage(error, "Your photos are still here. Check your connection and try again."), variant: "destructive" });

  const ready = files.length > 0 && (kind === "item" || Boolean(place.location));
  const spinner = busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />;

  return (
    // Closing keeps photos not yet saved
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="top-2 flex max-h-[calc(100dvh-1rem)] max-w-lg translate-y-0 flex-col gap-3 p-4 sm:top-[50%] sm:translate-y-[-50%]" data-testid="dialog-add">
        <DialogHeader>
          <DialogTitle>What are you photographing?</DialogTitle>
          <DialogDescription className="sr-only">Choose one, then add up to {MAX_VIEWS} photos of it.</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pb-1">
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="What are you photographing?">
            {KINDS.map((option) => (
              <button
                key={option.kind}
                type="button"
                role="radio"
                aria-checked={kind === option.kind}
                disabled={Boolean(busy)}
                onClick={() => setKind(option.kind)}
                className={cn("flex flex-col rounded-md border-2 p-2 text-left text-sm", kind === option.kind ? "border-primary bg-primary/5" : "border-border")}
                data-testid={`kind-${option.kind}`}
              >
                <span className="font-medium">{option.title}</span>
                <span className="text-xs text-muted-foreground">{option.detail}</span>
              </button>
            ))}
          </div>

          <PhotoPicker files={files} onFiles={setFiles} disabled={Boolean(busy)} />

          {kind === "space" ? (
            <>
              <PlaceFields place={details} onPlace={setDetails} disabled={Boolean(busy)} />
              {showDescription || details.description ? (
                <DescriptionField value={details.description} disabled={Boolean(busy)} onChange={(description) => setDetails({ ...details, description })} />
              ) : (
                <More label="Add a description" onClick={() => setShowDescription(true)} testId="button-show-description" />
              )}
            </>
          ) : (
            <>
              {showItemPlace || details.location || details.container ? (
                <PlaceFields place={details} onPlace={setDetails} disabled={Boolean(busy)} locationOptional />
              ) : (
                <More label="Add a location" onClick={() => setShowItemPlace(true)} testId="button-show-place" />
              )}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-5 w-5"
                  checked={identifyItem}
                  disabled={Boolean(busy)}
                  onChange={(event) => {
                    setIdentifyItem(event.target.checked);
                    localStorage.setItem(SKIP_AI_KEY, String(!event.target.checked));
                  }}
                  data-testid="checkbox-identify-item"
                />
                Identify it with AI when I save
              </label>
            </>
          )}

          <button type="button" className="text-sm text-muted-foreground underline" disabled={Boolean(busy)} onClick={onSortLater} data-testid="button-batch-capture">
            Upload a batch of photos to sort later
          </button>
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t pt-3">
          {kind === "space" ? (
            <>
              <Button className="h-11" onClick={() => saveCollection(false)} disabled={Boolean(busy) || !ready} data-testid="button-save-collection">
                {spinner}
                {busy ?? (files.length > 0 && !place.location ? "Add a location to save" : "Save collection")}
              </Button>
              {ready && !busy && (
                <Button variant="outline" className="h-11" onClick={() => saveCollection(true)} data-testid="button-save-identify">
                  <Sparkles className="mr-2 h-4 w-4" /> Save and identify objects with AI
                </Button>
              )}
            </>
          ) : (
            <Button className="h-11" onClick={saveItem} disabled={Boolean(busy) || !ready} data-testid="button-save-item">
              {spinner}
              {busy ?? "Save item"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function More({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) {
  return (
    <button type="button" className="flex items-center py-1 text-sm font-medium text-primary" onClick={onClick} data-testid={testId}>
      <Plus className="mr-1 h-4 w-4" /> {label}
    </button>
  );
}

export function DescriptionField({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1">
      <Label htmlFor="collection-description">Description (optional)</Label>
      <Input
        id="collection-description"
        className="text-base"
        placeholder="e.g. Travel books and maps"
        maxLength={300}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        data-testid="input-description"
      />
    </div>
  );
}

function PhotoPicker({ files, onFiles, disabled }: { files: File[]; onFiles: (files: File[]) => void; disabled: boolean }) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [previews, setPreviews] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  const picked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = ""; // allows the same photo to be picked again after removal
    if (!chosen.length) return;
    const sorted = sortPhotos(chosen, MAX_VIEWS - files.length);
    setProblems(sorted.problems);
    if (sorted.usable.length) onFiles([...files, ...sorted.usable]);
  };

  const full = files.length >= MAX_VIEWS;
  return (
    <div className="space-y-2">
      <input ref={camera} type="file" accept={PHOTO_TYPES} capture="environment" className="hidden" onChange={picked} data-testid="input-add-camera" />
      <input ref={library} type="file" accept={PHOTO_TYPES} multiple className="hidden" onChange={picked} data-testid="input-add-files" />
      <div className="grid grid-cols-2 gap-2">
        <Button className="h-14" onClick={() => camera.current?.click()} disabled={disabled || full} data-testid="button-add-camera">
          <Camera className="mr-2 h-5 w-5" /> Take photo
        </Button>
        <Button variant="outline" className="h-14" onClick={() => library.current?.click()} disabled={disabled || full} data-testid="button-add-library">
          <Images className="mr-2 h-5 w-5" /> Choose
        </Button>
      </div>
      {previews.length > 0 && (
        <div className="grid grid-cols-4 gap-2" data-testid="add-previews">
          {previews.map((url, index) => (
            <div key={url} className="relative aspect-square overflow-hidden rounded-md border">
              <img src={url} alt={`View ${index + 1}`} className="h-full w-full object-cover" />
              <button
                type="button"
                className="absolute right-0 top-0 rounded-bl-md bg-black/60 p-1.5 text-white"
                onClick={() => onFiles(files.filter((_, i) => i !== index))}
                disabled={disabled}
                aria-label={`Remove photo ${index + 1}`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Up to {MAX_VIEWS} views, {MAX_PHOTO_MB} MB each. Your originals are kept at full quality.
      </p>
      {problems.length > 0 && (
        <div role="alert" className="space-y-1 rounded-md bg-amber-50 p-2 text-sm text-amber-900" data-testid="text-photo-problems">
          {problems.map((problem) => <p key={problem} className="break-words">{problem}</p>)}
        </div>
      )}
    </div>
  );
}
