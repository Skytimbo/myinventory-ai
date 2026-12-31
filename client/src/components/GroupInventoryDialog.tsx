import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, Undo2, X } from "lucide-react";
import type { BatchContext, GroupProposal, GroupProposalItem, InventoryItem, Photo, PhotoBox, PhotoCrop } from "@shared/schema";
import { CroppedPhoto } from "@/components/CroppedPhoto";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { describeContext, invalidateCaptureQueries } from "@/lib/captureQueries";
import { defaultPicture, forgetDrafts, proposalConcerns, proposedPicture, storedDrafts, storeDrafts } from "@/lib/groupInventory";
import { centerBox, scaleBox, smallPhoto } from "@/lib/photoBox";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";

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

type Step = "photos" | "review" | "done";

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
  /** A saved collection */
  batchId: string;
  onClose: () => void;
}

/**
 * Identify what is in a saved collection: find items (AI, once per
 * collection), review, save. Mounting it is the owner's request to identify.
 */
export function GroupInventoryDialog({ batchId, onClose }: GroupInventoryDialogProps) {
  const { toast } = useToast();
  const [step, setStep] = useState<Step>("photos");
  const [group, setGroup] = useState<GroupView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  const showGroup = (view: GroupView) => {
    setGroup(view);
    if (view.proposal) {
      const stored = storedDrafts(view.batchId);
      setDrafts(Object.fromEntries(view.proposal.items.map((item) => [item.id, { ...toDraft(item), ...stored[item.id] }])));
      setStep("review");
    }
  };

  // Closing the list, or the page, keeps the owner's corrections
  useEffect(() => {
    if (group && step === "review") storeDrafts(group.batchId, drafts);
  }, [group, step, drafts]);

  // The AI is asked only if this collection has no list yet
  useEffect(() => {
    let current = true;
    setBusy("Opening…");
    apiRequest("GET", `/api/capture-batches/${batchId}/group`)
      .then((response) => response.json())
      .then(async (view: GroupView) => {
        if (!current) return;
        if (view.savedItems.length) {
          forgetDrafts(batchId);
          void invalidateCaptureQueries();
          toast({ title: "Already saved", description: "These items are in your inventory." });
          onClose();
          return;
        }
        showGroup(view);
        if (!view.proposal) await findItems();
      })
      .catch((error) => {
        if (!current) return;
        fail("Could not open these photos", error);
        onClose();
      })
      .finally(() => current && setBusy(null));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  const fail = (title: string, error: unknown) =>
    toast({ title, description: apiErrorMessage(error, "Check your connection and try again."), variant: "destructive" });

  const findItems = async () => {
    setBusy("Finding items…");
    try {
      showGroup(await (await apiRequest("POST", `/api/capture-batches/${batchId}/group-proposal`)).json());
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
      forgetDrafts(group.batchId);
      setSavedCount(result.items.length);
      setStep("done");
    } catch (error) {
      fail("Could not save items", error);
      if (error instanceof Error && error.message.includes("ALREADY_CONFIRMED")) {
        await invalidateCaptureQueries();
        forgetDrafts(group.batchId);
        onClose();
      }
    } finally {
      setBusy(null);
    }
  };

  const update = (id: string, change: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...change } }));

  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="top-2 flex max-h-[calc(100dvh-1rem)] max-w-lg translate-y-0 flex-col gap-3 p-4 sm:top-[50%] sm:translate-y-[-50%]" data-testid="dialog-group-inventory">
        <DialogHeader>
          <DialogTitle>
            {step === "photos" ? "Identify items" : step === "review" ? "Review the list" : `${count(savedCount)} saved`}
          </DialogTitle>
          <DialogDescription>
            {step === "photos"
              ? "AI lists what it sees for you to review. Nothing is saved until you say so."
              : step === "review"
                ? `${included.length === items.length ? items.length === 1 ? "1 item is included" : `All ${count(items.length)} are included` : `${included.length} of ${count(items.length)} included`}. Remove any you don't want, then save.`
                : "You can find them in your inventory."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-1">
          {step === "photos" && group && <PhotoStrip photos={group.photos} />}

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
          {step === "photos" && (
            <Button className="h-11 flex-1" onClick={findItems} disabled={Boolean(busy)} data-testid="button-find-items">
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {busy ?? "Try again"}
            </Button>
          )}
          {step === "review" && (
            <Button className="h-11 flex-1" onClick={save} disabled={Boolean(busy) || included.length === 0 || unnamed} data-testid="button-group-save">
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
              {busy ?? `Save ${count(included.length)}`}
            </Button>
          )}
          {step === "done" && (
            <Button className="h-11 flex-1" onClick={onClose} data-testid="button-group-done">
              Done
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PhotoStrip({ photos }: { photos: Photo[] }) {
  return (
    <div className="flex gap-2">
      {photos.map((photo, index) => (
        <a key={photo.id} href={photo.objectPath} target="_blank" rel="noreferrer" className="w-16">
          <img src={smallPhoto(photo.objectPath)} alt={`Photo ${index + 1}`} className="aspect-square w-full rounded-md border object-cover" />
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
