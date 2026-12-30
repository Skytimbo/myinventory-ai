import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Images, Loader2, Pencil, Sparkles } from "lucide-react";
import type { Collection, Photo } from "@shared/schema";
import { DescriptionField } from "@/components/AddDialog";
import { GroupInventoryDialog } from "@/components/GroupInventoryDialog";
import { PlaceFields } from "@/components/PlaceFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { COLLECTIONS_KEY, invalidateCaptureQueries } from "@/lib/captureQueries";
import { inPlace, matchesCollection, places } from "@/lib/collections";
import { smallPhoto } from "@/lib/photoBox";
import { apiErrorMessage, apiRequest } from "@/lib/queryClient";

/** Shown before "Show all", so items below stay within reach */
const FIRST = 6;

interface CollectionsProps {
  openId: string | null;
  onOpen: (id: string | null) => void;
  /** The open collection's items are being found or reviewed */
  identifying: boolean;
  onIdentifying: (identifying: boolean) => void;
}

/** Saved collections: find one by place, description or container, and look through its photos */
export function Collections({ openId, onOpen, identifying, onIdentifying }: CollectionsProps) {
  const { data: collections = [] } = useQuery<Collection[]>({ queryKey: COLLECTIONS_KEY });
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState("");
  const [showAll, setShowAll] = useState(false);

  if (collections.length === 0) return null;

  const opened = collections.find((collection) => collection.id === openId);
  const found = collections.filter((collection) => inPlace(collection, place) && matchesCollection(collection, query));
  const shown = showAll ? found : found.slice(0, FIRST);

  return (
    <section className="space-y-3" data-testid="section-collections">
      <h2 className="text-2xl font-semibold">
        Collections <span className="text-xl text-muted-foreground" data-testid="text-collection-count">({found.length})</span>
      </h2>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="search"
          className="h-11 text-base"
          placeholder="Search place, description or container"
          aria-label="Search collections"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          data-testid="input-search-collections"
        />
        <select
          className="h-11 w-full rounded-md border bg-background px-3 text-base sm:w-72"
          aria-label="Browse by location"
          value={place}
          onChange={(event) => setPlace(event.target.value)}
          data-testid="select-collection-place"
        >
          <option value="">All locations</option>
          {places(collections).map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
      </div>

      {found.length === 0 && <p className="text-sm text-muted-foreground">No collections match.</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {shown.map((collection) => (
          <button
            key={collection.id}
            type="button"
            className="flex min-w-0 flex-col items-stretch justify-start overflow-hidden rounded-lg border text-left"
            onClick={() => onOpen(collection.id)}
            data-testid={`collection-${collection.id}`}
          >
            <span className="relative block aspect-[4/3] w-full shrink-0 bg-muted">
              <img src={collection.photos[0] && smallPhoto(collection.photos[0].objectPath)} alt="" loading="lazy" className="h-full w-full object-cover" />
              <span className="absolute right-1 top-1 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">
                <Images className="h-3 w-3" /> {collection.photos.length}
              </span>
            </span>
            <span className="block space-y-0.5 p-2 text-sm">
              <span className="block break-words font-medium">{collection.location}</span>
              {collection.container && <span className="block break-words text-muted-foreground">{collection.container}</span>}
              {collection.identification === "proposed" && <span className="block font-medium text-primary">Items to review</span>}
              {collection.description && <span className="line-clamp-2 break-words text-muted-foreground">{collection.description}</span>}
            </span>
          </button>
        ))}
      </div>
      {found.length > FIRST && (
        <Button variant="ghost" onClick={() => setShowAll(!showAll)} data-testid="button-all-collections">
          {showAll ? "Show fewer" : `Show all ${found.length}`}
        </Button>
      )}

      {opened && !identifying && (
        <CollectionDialog collection={opened} onClose={() => onOpen(null)} onIdentify={() => onIdentifying(true)} />
      )}
      {opened && identifying && (
        <GroupInventoryDialog key={opened.id} batchId={opened.id} onClose={() => onIdentifying(false)} />
      )}
    </section>
  );
}

function CollectionDialog({ collection, onClose, onIdentify }: { collection: Collection; onClose: () => void; onIdentify: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-1rem)] max-w-2xl flex-col gap-3 overflow-y-auto p-4" data-testid="dialog-collection">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="break-words leading-snug">{collection.location}</DialogTitle>
          <DialogDescription className="break-words">
            {[collection.container, collection.description].filter(Boolean).join(" · ") || `Saved ${new Date(collection.savedAt).toLocaleDateString()}`}
          </DialogDescription>
        </DialogHeader>
        {editing ? (
          <EditForm collection={collection} onDone={() => setEditing(false)} />
        ) : (
          <button type="button" className="flex items-center self-start py-1 text-sm font-medium text-primary" onClick={() => setEditing(true)} data-testid="button-edit-collection">
            <Pencil className="mr-1 h-4 w-4" /> Edit details
          </button>
        )}
        <Gallery photos={collection.photos} />
        {collection.items.length > 0 && (
          <div className="text-sm" data-testid="collection-items">
            <p className="font-medium">Identified items</p>
            <ul className="list-disc pl-5">
              {collection.items.map((item) => <li key={item.id}>{item.name}</li>)}
            </ul>
          </div>
        )}
        {!editing && collection.identification !== "saved" && (
          <Button variant="outline" className="h-11 shrink-0" onClick={onIdentify} data-testid="button-identify-collection">
            <Sparkles className="mr-2 h-4 w-4" />
            {collection.identification === "proposed" ? "Continue reviewing items" : "Identify individual items with AI"}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Corrects the place or description. The photos can't be changed here. */
function EditForm({ collection, onDone }: { collection: Collection; onDone: () => void }) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState({
    location: collection.location,
    container: collection.container ?? "",
    description: collection.description ?? "",
  });
  const save = async () => {
    setSaving(true);
    try {
      await apiRequest("PATCH", `/api/collections/${collection.id}`, details);
      await invalidateCaptureQueries();
      onDone();
    } catch (error) {
      toast({ title: "Could not save changes", description: apiErrorMessage(error, "Check your connection and try again."), variant: "destructive" });
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="form-edit-collection">
      <PlaceFields
        place={details}
        onPlace={setDetails}
        disabled={saving}
        before={{ location: collection.location, container: collection.container ?? "" }}
      />
      <DescriptionField value={details.description} disabled={saving} onChange={(description) => setDetails({ ...details, description })} />
      {collection.identification === "saved" && (
        <p className="text-xs text-muted-foreground">Items identified here move with it, unless you gave them another location.</p>
      )}
      <div className="flex gap-2">
        <Button variant="outline" className="h-11" onClick={onDone} disabled={saving}>Cancel</Button>
        <Button className="h-11 flex-1" onClick={save} disabled={saving || !details.location.trim()} data-testid="button-save-details">
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save changes
        </Button>
      </div>
    </div>
  );
}

/** One photo at a time; swipe, or use the arrows. Tapping a photo opens the original. */
function Gallery({ photos }: { photos: Photo[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const show = (index: number) => {
    if (track.current) track.current.scrollLeft = index * track.current.clientWidth;
    setCurrent(index);
  };
  const arrow = "absolute top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white disabled:hidden";

  return (
    <div className="shrink-0 space-y-1">
      <div className="relative">
        <div
          ref={track}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-md bg-muted [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onScroll={({ currentTarget: el }) => el.clientWidth > 0 && setCurrent(Math.round(el.scrollLeft / el.clientWidth))}
          data-testid="collection-gallery"
        >
          {photos.map((photo, index) => (
            <a key={photo.id} href={photo.objectPath} target="_blank" rel="noreferrer" className="w-full shrink-0 snap-center [scroll-snap-stop:always]">
              <img
                src={photo.objectPath}
                alt={`View ${index + 1} of ${photos.length}`}
                loading={index < 2 ? "eager" : "lazy"}
                className="h-[55dvh] w-full bg-contain bg-center bg-no-repeat object-contain"
                // The small copy shows until the original arrives
                style={{ backgroundImage: `url("${smallPhoto(photo.objectPath)}")` }}
              />
            </a>
          ))}
        </div>
        {photos.length > 1 && (
          <>
            <button type="button" className={`${arrow} left-1`} disabled={current === 0} onClick={() => show(current - 1)} aria-label="Previous view" data-testid="button-previous-view">
              <ChevronLeft />
            </button>
            <button type="button" className={`${arrow} right-1`} disabled={current >= photos.length - 1} onClick={() => show(current + 1)} aria-label="Next view" data-testid="button-next-view">
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      <p className="text-center text-sm text-muted-foreground">
        <span aria-live="polite" data-testid="text-gallery-position">{current + 1} of {photos.length}</span> · Tap a photo for full size
      </p>
    </div>
  );
}
