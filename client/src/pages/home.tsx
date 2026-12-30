import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import type { Collection, InventoryItem } from "@shared/schema";
import { formatUsd, getValuationView } from "@shared/valuation";
import { CameraCapture } from "@/components/CameraCapture";
import { Dashboard } from "@/components/Dashboard";
import { ItemCard } from "@/components/ItemCard";
import { SearchFilter } from "@/components/SearchFilter";
import { BarcodeModal } from "@/components/BarcodeModal";
import { ExportModal } from "@/components/ExportModal";
import { BatchCaptureDialog } from "@/components/BatchCaptureDialog";
import { GroupInventoryDialog } from "@/components/GroupInventoryDialog";
import { Collections } from "@/components/Collections";
import { COLLECTIONS_KEY, invalidateCaptureQueries } from "@/lib/captureQueries";
import { unfinishedGroup } from "@/lib/groupInventory";
import { PhotoTray } from "@/components/PhotoTray";
import { Button } from "@/components/ui/button";
import { Boxes, Upload, Download, Loader2, Camera, Package, Zap, LogOut, Archive, Images } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiErrorMessage, apiRequest } from "@/lib/queryClient";
import { createItemUploadFormData, createItemMultiUploadFormData } from "@/lib/uploadService";

export default function Home() {
  const [showCapture, setShowCapture] = useState(false);
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showBatchCapture, setShowBatchCapture] = useState(false);
  const [showGroupInventory, setShowGroupInventory] = useState(false);
  const [resumedGroup, setResumedGroup] = useState<string | null>(null);
  const [isBackupDownloading, setIsBackupDownloading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [quickCapture, setQuickCapture] = useState(() => {
    // Persist preference in localStorage
    return localStorage.getItem("quickCapture") === "true";
  });
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [valueRange, setValueRange] = useState<[number, number]>([0, 10000]);
  const [dateRange, setDateRange] = useState<[Date | null, Date | null]>([null, null]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const logoutMutation = useMutation({
    mutationFn: async () => {
      return await apiRequest("POST", "/api/auth/logout");
    },
    onSuccess: () => {
      queryClient.clear();
      window.location.reload();
    },
  });

  useEffect(() => {
    fetch("/api/health")
      .then(r => r.json())
      .then(h => {
        console.log("BACKEND HEALTH:", h);
        if (!h.ok) {
          alert("Backend is not available. Check console.");
        }
      })
      .catch(() => alert("Cannot reach backend at /api/health"));
  }, []);

  const { data: items = [], isLoading } = useQuery<InventoryItem[]>({
    queryKey: ["/api/items"],
  });
  const { data: collections = [] } = useQuery<Collection[]>({ queryKey: COLLECTIONS_KEY });
  const unfinished = unfinishedGroup();

  const createItemMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const response = await apiRequest("POST", "/api/items", data);
      return await response.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      setShowCapture(false);

      // Check if AI analysis failed
      if (data._aiWarning) {
        toast({
          title: "Item Added (AI Unavailable)",
          description: data._aiWarning,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Item Added",
          description: "Your item has been successfully added to inventory.",
        });
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to add item. Please try again.",
        variant: "destructive",
      });
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("DELETE", `/api/items/${id}`, undefined);
    },
    onSuccess: () => {
      void invalidateCaptureQueries();
      toast({
        title: "Item Deleted",
        description: "Item has been removed from inventory.",
      });
    },
  });

  const identifyMutation = useMutation({
    mutationFn: async (itemId: string) => {
      const response = await apiRequest("POST", `/api/items/${itemId}/identify`);
      return (await response.json()) as InventoryItem;
    },
    onSuccess: (item) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      const uncertainty = item.identification?.uncertainty;
      toast({
        title: "Item Identified",
        description:
          uncertainty && uncertainty !== "low"
            ? `Identified as "${item.name}" with ${uncertainty} uncertainty. See AI details.`
            : `Identified as "${item.name}".`,
      });
    },
    onError: (error) => {
      toast({
        title: "Identification Failed",
        description: apiErrorMessage(error, "The item was not changed. Please try again."),
        variant: "destructive",
      });
    },
  });

  const estimateMutation = useMutation({
    mutationFn: async (itemId: string) => {
      const response = await apiRequest("POST", `/api/items/${itemId}/estimate-value`);
      return (await response.json()) as InventoryItem;
    },
    onSuccess: (item) => {
      queryClient.invalidateQueries({ queryKey: ["/api/items"] });
      const valuation = item.valuation;
      const description =
        valuation?.status === "estimated"
          ? `${formatUsd(valuation.low)}–${formatUsd(valuation.high)} (AI judgment, ${valuation.confidence ?? "low"} confidence).`
          : valuation?.status === "nonmarketable"
            ? "No realistic resale market for this item."
            : "A value can't be established from these photos. See AI details for what would help.";
      toast({ title: "Value Estimate Updated", description });
    },
    onError: (error) => {
      const notIdentified = error instanceof Error && error.message.includes("NOT_IDENTIFIED");
      toast({
        title: "Estimate Failed",
        description: notIdentified
          ? "Identify the item before estimating its value."
          : apiErrorMessage(error, "Existing data was not changed. Please try again."),
        variant: "destructive",
      });
    },
  });

  // Persist quickCapture preference
  const handleQuickCaptureToggle = useCallback((checked: boolean) => {
    setQuickCapture(checked);
    localStorage.setItem("quickCapture", String(checked));
  }, []);

  const handleImageCapture = async (imageDataUrl: string, location?: string) => {
    const blob = await fetch(imageDataUrl).then(res => res.blob());
    const formData = createItemUploadFormData(blob, "capture.jpg");

    if (location) {
      formData.append("location", location);
    }

    // Quick Capture mode: skip AI analysis for fast upload
    if (quickCapture) {
      formData.append("skipAI", "true");
    }

    createItemMutation.mutate(formData);
  };

  const handleDownloadBackup = useCallback(async () => {
    setIsBackupDownloading(true);

    try {
      const response = await fetch("/api/backup", {
        method: "GET",
        credentials: "include",
      });

      if (!response.ok) {
        throw new Error(await readBackupError(response));
      }

      const blob = await response.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = getBackupFilename(response);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);

      toast({
        title: "Backup Downloaded",
        description: "Save this backup to iCloud Drive, Time Machine, or another backed-up location.",
      });
    } catch (error) {
      toast({
        title: "Backup Failed",
        description: error instanceof Error ? error.message : "Unable to create backup.",
        variant: "destructive",
      });
    } finally {
      setIsBackupDownloading(false);
    }
  }, [toast]);

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    // Convert FileList to array
    const filesArray = Array.from(fileList);

    // Validate max 10 images (PRD 0004)
    if (filesArray.length > 10) {
      toast({
        title: "Too Many Files",
        description: "Maximum 10 images allowed per item.",
        variant: "destructive",
      });
      return;
    }

    // Validate file types
    for (const file of filesArray) {
      if (!file.type.startsWith('image/')) {
        toast({
          title: "Invalid File",
          description: "Please select only image files.",
          variant: "destructive",
        });
        return;
      }
    }

    // Create FormData using appropriate function based on file count
    let formData: FormData;
    if (filesArray.length === 1) {
      // Single-image upload (backwards compatible)
      formData = createItemUploadFormData(filesArray[0], filesArray[0].name);
    } else {
      // Multi-image upload (PRD 0004)
      const filenames = filesArray.map(f => f.name);
      formData = createItemMultiUploadFormData(filesArray, filenames);
    }

    // Quick Capture mode: skip AI analysis for fast upload
    if (quickCapture) {
      formData.append("skipAI", "true");
    }

    createItemMutation.mutate(formData);

    // Reset input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const categories = useMemo(() => 
    Array.from(new Set(items.map(item => item.category))), 
    [items]
  );
  
  const locations = useMemo(() => 
    Array.from(new Set(items.map(item => item.location).filter((loc): loc is string => !!loc))), 
    [items]
  );
  
  const locationCounts = useMemo(() => 
    locations.reduce((acc, location) => {
      acc[location] = items.filter(item => item.location === location).length;
      return acc;
    }, {} as Record<string, number>), 
    [locations, items]
  );
  
  // Only current estimates have a value; unknown, stale, and legacy values are not $0
  const maxValue = useMemo(() =>
    Math.max(...items.map(item => getValuationView(item).currentValue ?? 0), 1000),
    [items]
  );
  const isValueFilterActive = valueRange[0] > 0 || valueRange[1] < maxValue;

  const filteredItems = useMemo(() => 
    items.filter(item => {
      const matchesSearch = item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.tags.some(tag => tag.toLowerCase().includes(searchQuery.toLowerCase()));
      
      const matchesCategory = selectedCategories.length === 0 || selectedCategories.includes(item.category);
      
      const matchesLocation = selectedLocations.length === 0 || 
        (item.location && selectedLocations.includes(item.location));
      
      const itemValue = getValuationView(item).currentValue;
      const matchesValue = !isValueFilterActive ||
        (itemValue !== null && itemValue >= valueRange[0] && itemValue <= valueRange[1]);
      
      const itemDate = new Date(item.createdAt);
      const matchesDateFrom = !dateRange[0] || itemDate >= dateRange[0];
      const matchesDateTo = !dateRange[1] || (() => {
        const endOfDay = new Date(dateRange[1]);
        endOfDay.setHours(23, 59, 59, 999);
        return itemDate <= endOfDay;
      })();
      const matchesDateRange = matchesDateFrom && matchesDateTo;
      
      return matchesSearch && matchesCategory && matchesLocation && matchesValue && matchesDateRange;
    }),
    [items, searchQuery, selectedCategories, selectedLocations, valueRange, isValueFilterActive, dateRange]
  );

  const handleCategoryToggle = useCallback((category: string) => {
    setSelectedCategories(prev =>
      prev.includes(category)
        ? prev.filter(c => c !== category)
        : [...prev, category]
    );
  }, []);

  const handleLocationToggle = useCallback((location: string) => {
    setSelectedLocations(prev =>
      prev.includes(location)
        ? prev.filter(l => l !== location)
        : [...prev, location]
    );
  }, []);

  const handleClearFilters = useCallback(() => {
    setSearchQuery("");
    setSelectedCategories([]);
    setSelectedLocations([]);
    setValueRange([0, maxValue]);
    setDateRange([null, null]);
  }, [maxValue]);

  if (showCapture) {
    return (
      <div className="min-h-screen bg-background">
        <CameraCapture onImageCapture={handleImageCapture} />
        {createItemMutation.isPending && (
          <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center z-50">
            <div className="bg-card p-8 rounded-xl shadow-lg text-center space-y-4">
              <Loader2 className="w-12 h-12 animate-spin text-primary mx-auto" data-testid="loader-analyzing" />
              <div>
                <h3 className="text-lg font-semibold mb-1">Analyzing Image...</h3>
                <p className="text-sm text-muted-foreground">AI is identifying your item</p>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <h1 className="min-w-0 truncate text-lg font-semibold sm:text-2xl" data-testid="text-app-title">MyInventory AI</h1>
          <div className="flex shrink-0 items-center gap-1 sm:gap-3">
            {/* Quick Capture Toggle */}
            <div className="flex items-center gap-1 sm:gap-2 sm:mr-2">
              <Switch
                id="quick-capture"
                checked={quickCapture}
                onCheckedChange={handleQuickCaptureToggle}
                data-testid="switch-quick-capture"
              />
              <label
                htmlFor="quick-capture"
                className="text-sm font-medium cursor-pointer flex items-center gap-1"
              >
                <Zap className={`w-4 h-4 ${quickCapture ? "text-yellow-500" : "text-muted-foreground"}`} />
                <span className="hidden sm:inline">Quick</span>
              </label>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileSelect}
              className="hidden"
              data-testid="file-input"
            />
            <Button
              onClick={() => fileInputRef.current?.click()}
              variant="outline"
              className="hidden sm:flex"
              data-testid="button-upload-image"
            >
              <Upload className="w-4 h-4 mr-2" />
              Upload Image
            </Button>
            <Button
              onClick={() => setShowBatchCapture(true)}
              variant="outline"
              className="px-3"
              data-testid="button-batch-capture"
            >
              <Images className="w-4 h-4 sm:mr-2" />
              <span className="hidden sm:inline">Batch capture</span>
            </Button>
            <Button className="px-3 sm:px-4" onClick={() => setShowCapture(true)} data-testid="button-add-item">
              <Camera className="w-4 h-4 mr-2" />
              Add<span className="hidden sm:inline">&nbsp;Item</span>
            </Button>
            <Button
              onClick={() => logoutMutation.mutate()}
              variant="ghost"
              size="icon"
              aria-label="Sign out"
              data-testid="button-logout"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8 space-y-8">
        <Dashboard items={items} />

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button className="h-12" onClick={() => setShowGroupInventory(true)} data-testid="button-group-inventory">
            <Camera className="w-5 h-5 mr-2" />
            Photograph a space
          </Button>
          {unfinished && !showGroupInventory && !resumedGroup && (
            <Button variant="outline" className="h-12" onClick={() => setResumedGroup(unfinished)} data-testid="button-resume-group">
              <Boxes className="w-5 h-5 mr-2" />
              Resume unfinished group
            </Button>
          )}
        </div>

        <Collections />

        <PhotoTray />

        <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <h2 className="text-2xl md:text-3xl font-semibold">
              Inventory
              <span className="text-muted-foreground ml-2 text-xl" data-testid="text-filtered-count">
                ({filteredItems.length})
              </span>
            </h2>
            <div className="flex flex-col gap-2 md:items-end">
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={handleDownloadBackup}
                  disabled={(items.length === 0 && collections.length === 0) || isBackupDownloading}
                  data-testid="button-download-backup"
                >
                  {isBackupDownloading ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Archive className="w-4 h-4 mr-2" />
                  )}
                  Download Backup
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setShowExportModal(true)}
                  disabled={items.length === 0}
                  data-testid="button-open-export"
                >
                  <Download className="w-4 h-4 mr-2" />
                  Export CSV/PDF
                </Button>
              </div>
              <p className="max-w-md text-xs text-muted-foreground md:text-right">
                Export is human-readable only. Backup is the full recoverable archive with images. Save this backup to iCloud Drive, Time Machine, or another backed-up location.
              </p>
            </div>
          </div>

          <SearchFilter
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            categories={categories}
            selectedCategories={selectedCategories}
            onCategoryToggle={handleCategoryToggle}
            locations={locations}
            selectedLocations={selectedLocations}
            onLocationToggle={handleLocationToggle}
            locationCounts={locationCounts}
            maxValue={maxValue}
            valueRange={valueRange}
            onValueRangeChange={setValueRange}
            dateRange={dateRange}
            onDateRangeChange={setDateRange}
            onClearFilters={handleClearFilters}
          />
        </div>

        {isLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="animate-pulse">
                <div className="aspect-square bg-muted rounded-xl mb-4" />
                <div className="h-4 bg-muted rounded w-3/4 mb-2" />
                <div className="h-3 bg-muted rounded w-full" />
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="text-center py-16">
            <Package className="w-24 h-24 text-muted-foreground mx-auto mb-4" data-testid="icon-empty-state" />
            <h3 className="text-xl font-semibold mb-2">
              {items.length === 0 ? "No items yet" : "No items found"}
            </h3>
            <p className="text-muted-foreground mb-6">
              {items.length === 0
                ? "Start by adding your first item to the inventory"
                : "Try adjusting your search or filters"}
            </p>
            {items.length === 0 && (
              <Button onClick={() => setShowCapture(true)} data-testid="button-add-first-item">
                <Camera className="w-4 h-4 mr-2" />
                Add Your First Item
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {filteredItems.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                onDelete={(id) => deleteItemMutation.mutate(id)}
                onViewBarcode={setSelectedItem}
                onIdentify={(id) => identifyMutation.mutate(id)}
                onEstimateValue={(id) => estimateMutation.mutate(id)}
                isIdentifying={identifyMutation.isPending && identifyMutation.variables === item.id}
                isEstimating={estimateMutation.isPending && estimateMutation.variables === item.id}
              />
            ))}
          </div>
        )}
      </main>

      <BarcodeModal
        item={selectedItem}
        isOpen={!!selectedItem}
        onClose={() => setSelectedItem(null)}
      />

      <GroupInventoryDialog open={showGroupInventory} onOpenChange={setShowGroupInventory} />
      {resumedGroup && (
        <GroupInventoryDialog key={resumedGroup} open batchId={resumedGroup} onOpenChange={(open) => !open && setResumedGroup(null)} />
      )}

      <BatchCaptureDialog open={showBatchCapture} onOpenChange={setShowBatchCapture} />

      <ExportModal
        items={filteredItems}
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
      />
    </div>
  );
}

async function readBackupError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    if (typeof body?.error === "string") {
      return body.error;
    }
  } catch {
    // Fall through to a generic message.
  }

  return `Backup failed with HTTP ${response.status}`;
}

function getBackupFilename(response: Response): string {
  const disposition = response.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  if (match?.[1]) {
    return match[1];
  }

  return `myinventory-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz`;
}
