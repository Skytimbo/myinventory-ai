import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Camera, Check, Images, Loader2, Undo2, X } from "lucide-react";
import type { BatchContext, Collection, GroupProposal, GroupProposalItem, InventoryItem, Photo, PhotoBox, PhotoCrop } from "@shared/schema";
import { CroppedPhoto } from "@/components/CroppedPhoto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { COLLECTIONS_KEY, describeContext, invalidateCaptureQueries } from "@/lib/captureQueries";
import { recentLocations } from "@/lib/collections";
import { defaultPicture, forgetGroup, proposalConcerns, proposedPicture, rememberGroup, storedDrafts, storeDrafts } from "@/lib/groupInventory";
import { centerBox, scaleBox } from "@/lib/photoBox";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";

const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // the server's limit per photo
/** Size of a new box when the owner points at an item the AI did not place */
const NEW_BOX: PhotoBox = { left: 0, top: 0, width: 0.3, height: 0.3 };

const count = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

interface GroupView {
  batchId: string;
  context: BatchContext;
  photos: Photo[];
  proposal: GroupProposal | null;
  savedItems: InventoryItem[];
}

/** The owner's working copy of one proposal */
interface Draft {
  include: boolean;
  name: string;
  description: string;
  category: string;
  contents: string[];
  picture: PhotoCrop;
}

type Step = "photograph" | "review" | "done";
type Mode = "collection" | "items";
const NO_PLACE = { location: "", container: "", description: "" };
type Place = typeof NO_PLACE;

const toDraft = (item: GroupProposalItem): Draft => ({
  include: true,
  name: item.name,
  description: item.description,
  category: item.category,
  // AI-observed parts start unconfirmed
  contents: [],
  picture: defaultPicture(item),
});

interface GroupInventoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open photos that are already saved, instead of taking new ones */
  batchId?: string;
  /** The batch is a collection the owner asked to identify: ask the AI unless it already answered */
  identify?: boolean;
}

/**
 * Photograph one place or group from up to four angles, then either save it as
 * a collection (no AI) or list its items: photograph, review, save.
 */
export function GroupInventoryDialog({ open, onOpenChange, batchId, identify }: GroupInventoryDialogProps) {
  const { toast } = useToast();
  const [step, setStep] = useState<Step>("photograph");
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<Mode>(batchId ? "items" : "collection");
  const [place, setPlace] = useState(NO_PLACE);
  const [group, setGroup] = useState<GroupView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  const clear = () => {
    setStep("photograph");
    setFiles([]);
    setPlace(NO_PLACE);
    setGroup(null);
    setDrafts({});
  };

  const startOver = () => {
    if (group) forgetGroup(group.batchId);
    clear();
  };

  /** Closing keeps photos not yet uploaded, and an unfinished list, which can be resumed */
  const close = (next: boolean) => {
    if (busy) return;
    if (!next && group) {
      clear();
      setMode("collection");
    }
    onOpenChange(next);
  };

  const showGroup = (view: GroupView) => {
    setGroup(view);
    if (view.proposal) {
      const stored = storedDrafts(view.batchId);
      setDrafts(Object.fromEntries(view.proposal.items.map((item) => [item.id, { ...toDraft(item), ...stored[item.id] }])));
      setStep("review");
    }
  };

  useEffect(() => {
    if (group && step === "review") storeDrafts(group.batchId, drafts);
  }, [group, step, drafts]);

  // Open saved photos. Reading them never runs AI; only a request to identify does.
  useEffect(() => {
    if (!open || group || !batchId) return;
    let current = true;
    setBusy("Opening…");
    apiRequest("GET", `/api/capture-batches/${batchId}/group`)
      .then((response) => response.json())
      .then(async (view: GroupView) => {
        if (!current) return;
        if (view.savedItems.length) {
          forgetGroup(batchId);
          void invalidateCaptureQueries();
          toast({ title: "Already saved", description: "These items are in your inventory." });
          onOpenChange(false);
          return;
        }
        showGroup(view);
        if (identify && !view.proposal) await findItems(view);
      })
      .catch((error) => {
        if (!current) return;
        if (error instanceof Error && error.message.startsWith("404")) forgetGroup(batchId);
        fail("Could not open these photos", error);
        onOpenChange(false);
      })
      .finally(() => current && setBusy(null));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const fail = (title: string, error: unknown) =>
    toast({ title, description: apiErrorMessage(error, "Check your connection and try again."), variant: "destructive" });

  const addFiles = (added: File[]) => {
    const usable = added.filter((file) => file.size <= MAX_PHOTO_BYTES);
    if (usable.length < added.length) {
      toast({ title: "Photo too large", description: "Each photo can be up to 10 MB.", variant: "destructive" });
    }
    if (files.length + usable.length > MAX_PHOTOS) {
      toast({ title: `Up to ${MAX_PHOTOS} photos`, description: "Extra photos were not added." });
    }
    setFiles([...files, ...usable].slice(0, MAX_PHOTOS));
  };

  const saveCollection = async () => {
    setBusy("Saving…");
    try {
      const form = new FormData();
      files.forEach((file) => form.append("photos", file));
      Object.entries(place).forEach(([key, value]) => value.trim() && form.append(key, value.trim()));
      const saved: Collection = await (await apiRequest("POST", "/api/collections", form)).json();
      await invalidateCaptureQueries();
      toast({
        title: "Collection saved",
        description: describeContext({ location: saved.location, container: saved.container ?? undefined }),
        duration: 2500, // out of the way before the next shelf
      });
      clear();
      onOpenChange(false);
    } catch (error) {
      fail("Could not save the collection", error);
    } finally {
      setBusy(null);
    }
  };

  const findItems = async (saved: GroupView | null) => {
    try {
      let view = saved;
      if (!view) {
        setBusy("Saving photos…");
        const session = await (await apiRequest("POST", "/api/capture-sessions", { title: "Group inventory" })).json();
        const form = new FormData();
        files.forEach((file) => form.append("photos", file));
        (["location", "container"] as const).forEach((key) => place[key].trim() && form.append(key, place[key].trim()));
        const uploaded = await (await apiRequest("POST", `/api/capture-sessions/${session.id}/batches`, form)).json();
        // From here a retry reuses these photos instead of uploading them again
        view = { batchId: uploaded.batch.id, context: uploaded.batch.context, photos: uploaded.photos, proposal: null, savedItems: [] };
        rememberGroup(view.batchId);
        setGroup(view);
        void invalidateCaptureQueries();
      }
      setBusy("Finding items…");
      showGroup(await (await apiRequest("POST", `/api/capture-batches/${view.batchId}/group-proposal`)).json());
      void invalidateCaptureQueries();
    } catch (error) {
      fail("Could not find items", error);
    } finally {
      setBusy(null);
    }
  };

  const items = group?.proposal?.items ?? [];
  const included = items.filter((item) => drafts[item.id]?.include);
  const unnamed = included.some((item) => !drafts[item.id].name.trim() || !drafts[item.id].category.trim());
  const placeText = describeContext(group?.context ?? null);

  const save = async () => {
    if (!group) return;
    setBusy("Saving items…");
    try {
      const response = await apiRequest("POST", `/api/capture-batches/${group.batchId}/group-items`, {
        items: included.map((item) => {
          const { name, description, category, contents, picture } = drafts[item.id];
          return { proposalId: item.id, name: name.trim(), description: description.trim(), category: category.trim(), contents, picture };
        }),
      });
      const result: { items: InventoryItem[] } = await response.json();
      await invalidateCaptureQueries();
      forgetGroup(group.batchId);
      setSavedCount(result.items.length);
      setStep("done");
    } catch (error) {
      fail("Could not save items", error);
      if (error instanceof Error && error.message.includes("ALREADY_CONFIRMED")) {
        await invalidateCaptureQueries();
        startOver();
        onOpenChange(false);
      }
    } finally {
      setBusy(null);
    }
  };

  const update = (id: string, change: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...change } }));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="top-2 flex max-h-[calc(100dvh-1rem)] max-w-lg translate-y-0 flex-col gap-3 p-4 sm:top-[50%] sm:translate-y-[-50%]" data-testid="dialog-group-inventory">
        <DialogHeader>
          <DialogTitle>
            {step === "photograph" ? (group || (batchId && busy) ? "Identify items" : "Photograph a space") : step === "review" ? "Review the list" : `${count(savedCount)} saved`}
          </DialogTitle>
          <DialogDescription>
            {step === "photograph"
              ? `1 to ${MAX_PHOTOS} photos of the same space from different angles.`
              : step === "review"
                ? `${included.length === items.length ? items.length === 1 ? "1 item is included" : `All ${count(items.length)} are included` : `${included.length} of ${count(items.length)} included`}. Remove any you don't want, then save.`
                : "You can find them in your inventory."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-1">
          {step === "photograph" && (
            <PhotographStep
              mode={mode}
              onMode={setMode}
              files={files}
              savedPhotos={group?.photos ?? null}
              place={place}
              disabled={Boolean(busy)}
              onAdd={addFiles}
              onRemove={(index) => setFiles(files.filter((_, i) => i !== index))}
              onPlace={setPlace}
            />
          )}

          {step === "review" && group?.proposal && (
            <>
              {placeText && <p className="text-sm">Location: <strong>{placeText}</strong></p>}
              {group.proposal.notes && (
                <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900" data-testid="text-group-notes">
                  {group.proposal.notes}
                </p>
              )}
              {items.length === 0 && <p className="text-sm">No separate items were found. Try clearer or closer photos.</p>}
              {items.map((item) => (
                <ProposalCard
                  key={item.id}
                  item={item}
                  all={items}
                  photos={group.photos}
                  draft={drafts[item.id]}
                  onChange={(change) => update(item.id, change)}
                />
              ))}
            </>
          )}

          {step === "done" && (
            <p className="flex items-center gap-2 py-6 text-lg" data-testid="text-group-saved">
              <Check className="h-6 w-6 shrink-0 text-green-600" />
              <span>{placeText ? <>Saved to <strong>{placeText}</strong>.</> : "Saved to your inventory."}</span>
            </p>
          )}
        </div>

        <div className="flex shrink-0 gap-2 border-t pt-3">
          {step === "photograph" && (
            <>
              {group && !identify && (
                <Button variant="outline" onClick={startOver} disabled={Boolean(busy)} data-testid="button-group-restart">
                  Start over
                </Button>
              )}
              {mode === "collection" && !group ? (
                <Button
                  className="h-11 flex-1"
                  onClick={saveCollection}
                  disabled={Boolean(busy) || files.length === 0 || !place.location.trim()}
                  data-testid="button-save-collection"
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {busy ?? (files.length > 0 && !place.location.trim() ? "Add a location to save" : "Save collection")}
                </Button>
              ) : (
                <Button
                  className="h-11 flex-1"
                  onClick={() => findItems(group)}
                  disabled={Boolean(busy) || (!group && files.length === 0)}
                  data-testid="button-find-items"
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {busy ?? (group ? "Try again" : "Find items")}
                </Button>
              )}
            </>
          )}
          {step === "review" && (
            <>
              {!identify && (
                <Button variant="outline" className="h-11" onClick={startOver} disabled={Boolean(busy)} data-testid="button-group-restart">
                  Start over
                </Button>
              )}
              <Button className="h-11 flex-1" onClick={save} disabled={Boolean(busy) || included.length === 0 || unnamed} data-testid="button-group-save">
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
                {busy ?? `Save ${count(included.length)}`}
              </Button>
            </>
          )}
          {step === "done" && (
            <Button className="h-11 flex-1" onClick={() => close(false)} data-testid="button-group-done">
              Done
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const MODES: Array<{ mode: Mode; title: string; detail: string }> = [
  { mode: "collection", title: "Save a collection", detail: "Photos and a location. No AI." },
  { mode: "items", title: "Identify individual items", detail: "AI lists each thing to review." },
];

function PhotographStep(props: {
  mode: Mode;
  onMode: (mode: Mode) => void;
  files: File[];
  /** Set once uploaded; the photos can then no longer change */
  savedPhotos: Photo[] | null;
  place: Place;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (index: number) => void;
  onPlace: (place: Place) => void;
}) {
  const { mode, onMode, files, savedPhotos, place, disabled, onAdd, onRemove, onPlace } = props;
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const locationInput = useRef<HTMLInputElement>(null);
  const [previews, setPreviews] = useState<string[]>([]);
  const { data: collections = [] } = useQuery<Collection[]>({ queryKey: COLLECTIONS_KEY });
  const recent = recentLocations(collections).filter((location) => location !== place.location);

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  const picked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = ""; // allows the same photo to be picked again after removal
    if (chosen.length) onAdd(chosen);
  };

  if (savedPhotos) {
    return (
      <div className="space-y-2">
        <PhotoStrip photos={savedPhotos} />
        <p className="text-sm text-muted-foreground">These photos are saved.</p>
      </div>
    );
  }

  const full = files.length >= MAX_PHOTOS;
  // Listing JPEG makes iPhones convert HEIC photos
  const accept = "image/jpeg,image/png,image/webp";
  const field = (key: keyof Place, label: string, placeholder: string, maxLength: number) => (
    <div className="space-y-1">
      <Label htmlFor={`group-${key}`}>{label}</Label>
      <Input
        id={`group-${key}`}
        ref={key === "location" ? locationInput : undefined}
        className="text-base"
        placeholder={placeholder}
        maxLength={maxLength}
        value={place[key]}
        disabled={disabled}
        onChange={(event) => onPlace({ ...place, [key]: event.target.value })}
        data-testid={`input-group-${key}`}
      />
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="What to save">
        {MODES.map((option) => (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={mode === option.mode}
            disabled={disabled}
            onClick={() => onMode(option.mode)}
            className={cn("rounded-md border-2 p-2 text-left text-sm", mode === option.mode ? "border-primary bg-primary/5" : "border-border")}
            data-testid={`mode-${option.mode}`}
          >
            <span className="block font-medium">{option.title}</span>
            <span className="block text-xs text-muted-foreground">{option.detail}</span>
          </button>
        ))}
      </div>
      <input ref={camera} type="file" accept={accept} capture="environment" className="hidden" onChange={picked} data-testid="input-group-camera" />
      <input ref={library} type="file" accept={accept} multiple className="hidden" onChange={picked} data-testid="input-group-files" />
      <div className="grid grid-cols-2 gap-2">
        <Button className="h-14" onClick={() => camera.current?.click()} disabled={disabled || full} data-testid="button-group-camera">
          <Camera className="mr-2 h-5 w-5" /> Take photo
        </Button>
        <Button variant="outline" className="h-14" onClick={() => library.current?.click()} disabled={disabled || full} data-testid="button-group-library">
          <Images className="mr-2 h-5 w-5" /> Choose
        </Button>
      </div>
      {previews.length > 0 && (
        <div className="grid grid-cols-4 gap-2" data-testid="group-previews">
          {previews.map((url, index) => (
            <div key={url} className="relative aspect-square overflow-hidden rounded-md border">
              <img src={url} alt={`Angle ${index + 1}`} className="h-full w-full object-cover" />
              <button
                type="button"
                className="absolute right-0 top-0 rounded-bl-md bg-black/60 p-1.5 text-white"
                onClick={() => onRemove(index)}
                disabled={disabled}
                aria-label={`Remove photo ${index + 1}`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      {field("location", mode === "collection" ? "Location" : "Location (optional)", "Lake Street / Living room / Shelf 1", 120)}
      {recent.length > 0 && (
        <div className="flex flex-wrap gap-2" data-testid="recent-locations">
          {recent.map((location) => (
            <button
              key={location}
              type="button"
              disabled={disabled}
              className="rounded-full border px-3 py-1.5 text-left text-xs"
              onClick={() => {
                onPlace({ ...place, location });
                locationInput.current?.focus(); // ready to change just the last part
              }}
            >
              {location}
            </button>
          ))}
        </div>
      )}
      {mode === "collection" && field("description", "Description (optional)", "e.g. Travel books and maps", 300)}
      {field("container", "Container ID (optional)", "e.g. BIN-014", 60)}
    </>
  );
}

function PhotoStrip({ photos }: { photos: Photo[] }) {
  return (
    <div className="flex gap-2">
      {photos.map((photo, index) => (
        <a key={photo.id} href={photo.objectPath} target="_blank" rel="noreferrer" className="w-16">
          <img src={photo.objectPath} alt={`Photo ${index + 1}`} className="aspect-square w-full rounded-md border object-cover" />
        </a>
      ))}
    </div>
  );
}

/** Choose another photo, move or resize the crop, or use the whole photo */
function PictureEditor(props: {
  item: GroupProposalItem;
  photos: Photo[];
  picture: PhotoCrop;
  onChange: (picture: PhotoCrop) => void;
}) {
  const { item, photos, picture, onChange } = props;
  const { photoId, box } = picture;
  const selected = photos.find((photo) => photo.id === photoId);
  const supporting = photos.filter((photo) => item.photoIds.includes(photo.id));

  const point = (event: React.MouseEvent<HTMLButtonElement>) => {
    const frame = event.currentTarget.getBoundingClientRect();
    if (!frame.width || !frame.height) return;
    onChange({
      photoId,
      box: centerBox(box ?? NEW_BOX, (event.clientX - frame.left) / frame.width, (event.clientY - frame.top) / frame.height),
    });
  };
  const percent = (value: number) => `${value * 100}%`;

  return (
    <div className="space-y-2 rounded-md bg-muted/50 p-2 text-sm" data-testid={`picture-editor-${item.id}`}>
      {supporting.length > 1 && (
        <div className="flex gap-2">
          {supporting.map((photo) => (
            <button
              key={photo.id}
              type="button"
              className={cn("h-16 w-16 overflow-hidden rounded-md border-2", photo.id === photoId ? "border-primary" : "border-transparent")}
              aria-pressed={photo.id === photoId}
              aria-label={`Use photo ${photos.indexOf(photo) + 1}`}
              onClick={() => onChange(proposedPicture(item, photo.id))}
              data-testid={`button-angle-${item.id}-${photos.indexOf(photo) + 1}`}
            >
              <CroppedPhoto src={photo.objectPath} box={proposedPicture(item, photo.id).box} alt="" />
            </button>
          ))}
        </div>
      )}
      <p className="text-muted-foreground">Tap the item in the photo to move the box.</p>
      <button type="button" className="relative mx-auto block w-fit overflow-hidden rounded-md" onClick={point} aria-label="Move the box" data-testid={`button-point-${item.id}`}>
        <img src={selected?.objectPath} alt="" className="max-h-72 max-w-full" />
        {box && (
          <span
            className="pointer-events-none absolute border-2 border-yellow-400 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
            style={{ left: percent(box.left), top: percent(box.top), width: percent(box.width), height: percent(box.height) }}
          />
        )}
      </button>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={!box} onClick={() => box && onChange({ photoId, box: scaleBox(box, 0.85) })} data-testid={`button-tighter-${item.id}`}>
          Smaller box
        </Button>
        <Button variant="outline" size="sm" disabled={!box} onClick={() => box && onChange({ photoId, box: scaleBox(box, 1.18) })} data-testid={`button-wider-${item.id}`}>
          Bigger box
        </Button>
        <Button variant="outline" size="sm" disabled={!box} onClick={() => onChange({ photoId, box: null })} data-testid={`button-whole-${item.id}`}>
          Whole photo
        </Button>
      </div>
    </div>
  );
}

function ProposalCard(props: {
  item: GroupProposalItem;
  all: GroupProposalItem[];
  photos: Photo[];
  draft: Draft;
  onChange: (change: Partial<Draft>) => void;
}) {
  const { item, all, photos, draft, onChange } = props;
  const [added, setAdded] = useState("");
  const [editingPicture, setEditingPicture] = useState(false);
  const pictured = photos.find((photo) => photo.id === draft.picture.photoId);
  const concerns = proposalConcerns(item, all);
  const number = all.indexOf(item) + 1;

  if (!draft.include) {
    return (
      <div className="flex items-center justify-between rounded-md border border-dashed p-3 text-muted-foreground" data-testid={`proposal-${item.id}`}>
        <span className="line-through">{number}. {draft.name || item.name}</span>
        <Button variant="ghost" size="sm" onClick={() => onChange({ include: true })} data-testid={`button-restore-${item.id}`}>
          <Undo2 className="mr-1 h-4 w-4" /> Put back
        </Button>
      </div>
    );
  }

  const toggle = (part: string) =>
    onChange({ contents: draft.contents.includes(part) ? draft.contents.filter((x) => x !== part) : [...draft.contents, part] });
  const addPart = () => {
    const part = added.trim();
    if (part && !draft.contents.includes(part)) onChange({ contents: [...draft.contents, part] });
    setAdded("");
  };
  const parts = [...item.components, ...draft.contents.filter((part) => !item.components.includes(part))];

  return (
    <div className={cn("space-y-2 rounded-md border p-3", concerns.length > 0 && "border-amber-400")} data-testid={`proposal-${item.id}`}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="h-20 w-20 shrink-0 overflow-hidden rounded-md border"
          onClick={() => setEditingPicture(!editingPicture)}
          aria-label={`Change picture of item ${number}`}
          aria-expanded={editingPicture}
          data-testid={`button-picture-${item.id}`}
        >
          <CroppedPhoto src={pictured?.objectPath} box={draft.picture.box} alt={draft.name} />
        </button>
        <div className="min-w-0 flex-1 space-y-1">
          <Input
            className="text-base font-medium"
            aria-label={`Name of item ${number}`}
            maxLength={120}
            value={draft.name}
            onChange={(event) => onChange({ name: event.target.value })}
            data-testid={`input-name-${item.id}`}
          />
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>Item {number}</span>
            <Button variant="ghost" size="sm" className="px-2" onClick={() => onChange({ include: false })} data-testid={`button-exclude-${item.id}`}>
              <X className="mr-1 h-4 w-4" /> Remove
            </Button>
          </div>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        AI saw: {item.description}
        {item.position && ` ${item.position}.`}
      </p>
      {concerns.length > 0 && (
        <ul className="space-y-1 text-sm text-amber-800" data-testid={`concerns-${item.id}`}>
          {concerns.map((concern) => (
            <li key={concern} className="flex gap-1">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {concern}
            </li>
          ))}
        </ul>
      )}
      {editingPicture && <PictureEditor item={item} photos={photos} picture={draft.picture} onChange={(picture) => onChange({ picture })} />}
      <details className="text-sm">
        <summary className="cursor-pointer py-1">
          Contents and details{item.components.length > 0 && ` (AI saw: ${item.components.join(", ")})`}
        </summary>
        <div className="space-y-2 pt-1">
          {item.components.length > 0 && <p className="text-muted-foreground">Optional: tap each part you confirm is included.</p>}
          <div className="flex flex-wrap gap-2">
            {parts.map((part) => {
              const confirmed = draft.contents.includes(part);
              return (
                <button key={part} type="button" aria-pressed={confirmed} onClick={() => toggle(part)} data-testid={`part-${item.id}-${part}`}>
                  <Badge variant={confirmed ? "default" : "outline"} className="py-1.5 text-sm">
                    {confirmed && <Check className="mr-1 h-3 w-3" />}
                    {part}
                    {!confirmed && <span className="ml-1 font-normal text-muted-foreground">AI saw</span>}
                  </Badge>
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <Input
              className="text-base"
              placeholder="Add contents, e.g. 12 drill bits"
              aria-label={`Add contents of item ${number}`}
              maxLength={80}
              value={added}
              onChange={(event) => setAdded(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && addPart()}
              onBlur={addPart}
              data-testid={`input-part-${item.id}`}
            />
            <Button variant="outline" onClick={addPart}>Add</Button>
          </div>
          <Label htmlFor={`category-${item.id}`}>Category</Label>
          <Input id={`category-${item.id}`} className="text-base" maxLength={60} value={draft.category} onChange={(event) => onChange({ category: event.target.value })} data-testid={`input-category-${item.id}`} />
          <Label htmlFor={`description-${item.id}`}>Description</Label>
          <Textarea id={`description-${item.id}`} className="text-base" rows={2} maxLength={1000} value={draft.description} onChange={(event) => onChange({ description: event.target.value })} data-testid={`input-description-${item.id}`} />
        </div>
      </details>
    </div>
  );
}
