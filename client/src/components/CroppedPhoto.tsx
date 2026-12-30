import { useState, type ImgHTMLAttributes } from "react";
import type { PhotoBox } from "@shared/schema";
import { cropStyle } from "@/lib/photoBox";
import { cn } from "@/lib/utils";

interface CroppedPhotoProps extends ImgHTMLAttributes<HTMLImageElement> {
  /** The part to show; the whole photo, filling the frame, when absent */
  box?: PhotoBox | null;
}

/** A photo, or one part of it, filling a square parent */
export function CroppedPhoto({ box, className, onLoad, style, ...props }: CroppedPhotoProps) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  if (!box) return <img className={cn("h-full w-full object-cover", className)} onLoad={onLoad} style={style} {...props} />;
  return (
    <div className="relative h-full w-full overflow-hidden bg-muted">
      <img
        {...props}
        // The size is known only once loaded; until then a crop would be wrong
        className={cn("absolute max-w-none", !size && "h-full w-full opacity-0", className)}
        style={{ ...style, ...(size ? cropStyle(box, size.width, size.height) : {}) }}
        onLoad={(event) => {
          setSize({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 });
          onLoad?.(event);
        }}
      />
    </div>
  );
}
