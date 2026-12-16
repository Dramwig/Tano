// SPDX-License-Identifier: Apache-2.0
import { splitFrontmatter } from '@tano.page/editor/syntax';
import {
  frontmatterValue,
  removeFrontmatterProperty,
  updateFrontmatterProperty,
} from '@tano.page/editor/frontmatter-display';

export type AppearanceProperty = 'icon' | 'cover';

export function appearanceProperty(markdown: string, key: AppearanceProperty) {
  return frontmatterValue(splitFrontmatter(markdown).prefix, key);
}

export function appearanceText(markdown: string, key: AppearanceProperty): string {
  try {
    const property = appearanceProperty(markdown, key);
    return property?.kind === 'text' ? property.value : '';
  } catch {
    return '';
  }
}

/**
 * Page width is a property of the page itself, so templates, copies and other machines keep
 * the layout the page was designed for:
 *
 *   width: full    → full width (dashboards, wide tables, side-by-side columns)
 *   width: normal  → readable text width (the default; written only to override a legacy value)
 *
 * Older workspaces stored full-width pages in `.tano` (`pageWidthLimits`). That value is only
 * read as a fallback for pages without the property and is never written again.
 */
export type PageWidth = 'full' | 'normal';

export function pageWidthProperty(markdown: string): PageWidth | undefined {
  try {
    const property = frontmatterValue(splitFrontmatter(markdown).prefix, 'width');
    const value = property?.kind === 'text' ? property.value.trim().toLowerCase() : '';
    return value === 'full' || value === 'normal' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Effective width: the page's own property, else the legacy workspace value, else normal. */
export function effectivePageWidth(markdown: string, legacyFull = false): PageWidth {
  return pageWidthProperty(markdown) ?? (legacyFull ? 'full' : 'normal');
}

/**
 * Markdown after choosing a width. Returning to normal removes the property, unless a legacy
 * workspace value would otherwise keep the page wide; then `width: normal` records the choice.
 */
export function withPageWidth(markdown: string, width: PageWidth, legacyFull = false): string {
  const current = frontmatterValue(splitFrontmatter(markdown).prefix, 'width');
  if (width === 'normal' && !legacyFull)
    return current ? removeFrontmatterProperty(markdown, 'width') : markdown;
  return updateFrontmatterProperty(markdown, current ? 'width' : null, 'width', 'text', width);
}
