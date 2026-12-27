## Icons on the first render

Every in-app icon must render offline on the first frame, including icons in menus, dialogs,
empty states and toggles. Draw simple inline SVG paths or CSS shapes. Avoid emoji, Unicode
symbols, icon fonts, remote images, CDN libraries and external SVG sprites. Use a short
visible text label in the user's language if a reliable drawing is unavailable.

Give each SVG an explicit width, height and matching viewBox. Keep paths and strokes inside
the bounds. Set a contrasting color on the control and use currentColor for stroke or fill.
For example, a check mark in a labeled button can use this markup.

```html
<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
     stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M4 12l5 5L20 6"/>
</svg>
```

For dynamic SVG nodes use createElementNS("http://www.w3.org/2000/svg", tag).
Before submitting, review each icon and its alternate states for missing assets, invalid paths,
zero size, clipping and low contrast. Give icon-only controls an accessible name.
