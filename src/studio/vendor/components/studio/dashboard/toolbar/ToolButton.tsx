"use client";
// One button of the dashboard's toolbar: an icon, a name that is the tooltip (and the label when the button is one of the main ones), a "pressed" look for switches. It forwards its ref and passes every other prop on to the button,
// so a popover can use it as its trigger (<PopoverTrigger asChild><ToolButton …/></PopoverTrigger>).
import { createContext, forwardRef, useContext, type ComponentPropsWithoutRef } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** True inside the toolbar's "More tools" tray, where a group that had no room in the row is listed: there every button is a
 *  full-width row with its name beside the icon, the way a menu reads. */
export const ToolTrayContext = createContext(false);

export interface ToolButtonProps extends Omit<ComponentPropsWithoutRef<typeof Button>, "children" | "size" | "variant"> {
  icon: LucideIcon;
  /** The name: the tooltip, the accessible name and, when `showLabel` is set, the text beside the icon. */
  label: string;
  /** What the button does, a sentence for the tooltip under the name. */
  hint?: string;
  /** A switch that is on. */
  pressed?: boolean;
  /** The text stays beside the icon: for the one or two buttons a person looks for first. */
  showLabel?: boolean;
  /** A call to action (Apply, Export): drawn filled. */
  primary?: boolean;
}

export const ToolButton = forwardRef<HTMLButtonElement, ToolButtonProps>(function ToolButton({ icon: Icon, label, hint, pressed, showLabel, primary, className, title, ...rest }, ref) {
  void title;
  const inTray = useContext(ToolTrayContext);
  // Its own provider, so a button works in a panel that is mounted on its own as well as inside the toolbar (which sets the same delay for all of them).
  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={ref}
            type="button"
            size="sm"
            variant={primary ? "default" : "ghost"}
            aria-label={label}
            aria-pressed={pressed}
            className={cn(
              "h-8 shrink-0 gap-1.5 px-2 text-xs font-medium",
              !primary && "text-foreground/80 hover:text-foreground",
              pressed && !primary && "bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary",
              !showLabel && !primary && !inTray && "w-8 px-0",
              inTray && "w-full justify-start px-2",
              className,
            )}
            {...rest}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {(showLabel || primary || inTray) && <span className={inTray ? "truncate" : undefined}>{label}</span>}
          </Button>
        </TooltipTrigger>
        <TooltipContent side={inTray ? "right" : "bottom"} className="max-w-64 px-2 py-1 text-xs">
          <div className="font-medium">{label}</div>
          {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
});
