import type { BoxRect } from '../dom-hub';
import type { ComposerParts, HostRoleQuery, HostSlotId } from './types';

export interface HostAdapterContext {
  readonly doc: Document;
  getSlot(slot: HostSlotId): HTMLElement | null;
  getAllSlots(slot: HostSlotId): HTMLElement[];
  queryAllRole(role: HostRoleQuery, root?: ParentNode): HTMLElement[];
  safeComputedStyle(el: Element | null): CSSStyleDeclaration | null;
  isVisibleInTree(
    el: HTMLElement,
    maxAncestorCheck?: number,
    allowSelfZeroOpacity?: boolean,
    allowAnimatingAncestorZeroOpacity?: boolean
  ): boolean;
  hasActiveLayoutEngine(): boolean;
  sampleNativeRadiusPx(
    el: HTMLElement,
    fallbackPx: number,
    rect: BoxRect | null,
    bypassCache?: boolean
  ): number;
  findFirstCodeElement(): HTMLElement | null;
  findSheetElement(): HTMLElement | null;
  findAuxSplitElements(): HTMLElement[];
  findAuxSplitElement(): HTMLElement | null;
  findLeftSidebarPane(): HTMLElement | null;
  detectHostColorScheme(): 'dark' | 'light';
  collectComposerParts(): ComposerParts[];
  isFloatingButtonHidden(el: Element | null | undefined): boolean;
  isElementFadedOut(el: Element | null | undefined): boolean;
  isStreamingTextMutationTarget(node: Node | null): boolean;
  collectBrowserHoleElements(): HTMLElement[];
  getRegionAResizeTargets(): HTMLElement[];
  getAuxSplitResizeTargets(): HTMLElement[];
  recordCollectorError(): void;
  getCollectorErrorCount(): number;
}
