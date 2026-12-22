// Vendored from Cult UI (https://www.cult-ui.com, MIT, nolly-studio/cult-ui) — registry item "halo-tabs".
// Adapted for Tywin: import paths, theme colours and Tywin-specific props. See web/THIRD_PARTY_NOTICES.md.
// Tywin: the magenta / violet / cyan halo is replaced by a restrained gold halo from the Tywin palette.

import type { ComponentProps } from "react"
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs"

import { cn } from "../../lib/utils.ts"

/** Ambient glow under the active pill, in the Tywin accent. */
const TAB_GRADIENT_GLOW =
  "linear-gradient(90deg, transparent 0%, rgba(213,188,134,0.18) 25%, rgba(213,188,134,0.32) 50%, rgba(213,188,134,0.18) 75%, transparent 100%)"

export type HaloTabsVariant = "underline" | "pill"

export function HaloTabs({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      {...props}
      className={cn(
        "group/halo-tabs grid w-full min-w-0 max-w-full flex-1 grid-cols-[minmax(0,1fr)] gap-3",
        "data-[orientation=vertical]:flex data-[orientation=vertical]:flex-row data-[orientation=vertical]:gap-4",
        className
      )}
      data-slot="halo-tabs"
    />
  )
}

export function HaloTabsList({
  className,
  variant = "underline",
  ...props
}: ComponentProps<typeof TabsPrimitive.List> & {
  variant?: HaloTabsVariant
}) {
  return (
    <TabsPrimitive.List
      {...props}
      className={cn(
        "group/halo-tabs-list relative flex w-fit min-w-0 flex-wrap items-center gap-1",
        variant === "underline" &&
          "w-full gap-6 border-white/[0.06] border-b pb-px data-[orientation=vertical]:flex-col data-[orientation=vertical]:gap-2 data-[orientation=vertical]:border-b-0 data-[orientation=vertical]:border-l data-[orientation=vertical]:pb-0 data-[orientation=vertical]:pl-px",
        variant === "pill" &&
          "gap-0 rounded-full border border-white/[0.07] bg-surface/60 p-1 shadow-[0_1px_0_rgba(255,255,255,0.04)_inset]",
        className
      )}
      data-slot="halo-tabs-list"
      data-variant={variant}
    />
  )
}

export function HaloTabsTrigger({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Tab>) {
  return (
    <TabsPrimitive.Tab
      {...props}
      className={cn(
        "relative z-1 inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-md px-3 py-2",
        "font-medium text-ink-3 text-sm tracking-tight antialiased",
        "outline-none transition-colors duration-200 ease-out",
        "focus-visible:ring-2 focus-visible:ring-gold/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        "disabled:pointer-events-none disabled:opacity-50",
        "data-active:text-ink",
        "group-data-[variant=pill]/halo-tabs-list:rounded-full group-data-[variant=pill]/halo-tabs-list:px-4 group-data-[variant=pill]/halo-tabs-list:py-2",
        "group-data-[variant=underline]/halo-tabs-list:data-active:bg-transparent",
        className
      )}
      data-slot="halo-tabs-trigger"
    />
  )
}

export function HaloTabsIndicator({
  className,
  variant = "underline",
  ...props
}: ComponentProps<typeof TabsPrimitive.Indicator> & {
  variant?: HaloTabsVariant
}) {
  return (
    <TabsPrimitive.Indicator
      {...props}
      className={cn(
        "pointer-events-none absolute z-0",
        variant === "underline" &&
          "-bottom-px left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-none bg-gold transition-[left,width] duration-300 ease-out motion-reduce:transition-none",
        variant === "pill" &&
          "top-(--active-tab-top) left-(--active-tab-left) h-(--active-tab-height) w-(--active-tab-width) rounded-full transition-[left,width,top,height] duration-300 ease-out motion-reduce:transition-none",
        className
      )}
      data-slot="halo-tabs-indicator"
    >
      {variant === "pill" ? (
        <span
          aria-hidden
          className="absolute inset-0 overflow-hidden rounded-full bg-raised shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_0_0_1px_rgba(213,188,134,0.22)]"
        />
      ) : null}
      {variant === "pill" ? (
        <span
          aria-hidden
          className="-bottom-px pointer-events-none absolute inset-x-2 h-1/2 rounded-b-full opacity-70 blur-sm"
          style={{ background: TAB_GRADIENT_GLOW }}
        />
      ) : null}
    </TabsPrimitive.Indicator>
  )
}

export function HaloTabsContent({
  className,
  ...props
}: ComponentProps<typeof TabsPrimitive.Panel>) {
  return (
    <TabsPrimitive.Panel
      {...props}
      className={cn("w-full min-w-0 text-pretty text-ink text-sm/relaxed outline-none", className)}
      data-slot="halo-tabs-content"
    />
  )
}

export type HaloTabsProps = ComponentProps<typeof TabsPrimitive.Root>
