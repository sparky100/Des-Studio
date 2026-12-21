// ui/shared/entityIcons.jsx — the small fixed icon set a modeller can pick for
// an entity type (queue markers) or a resource type (server markers).
// An icon is OPTIONAL display only: no engine code reads it. With no icon set
// (or an unknown key, e.g. from a newer model opened in an older build) the
// Run canvas draws its original dots and squares.
// Every icon is a 24x24 glyph drawn with currentColor and rendered in a fixed
// square box, so swapping a dot for an icon never changes a card's height.

const P = {
  person:   <><circle cx="12" cy="7" r="4" /><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8z" /></>,
  vehicle:  <><path d="M3 13l2-6h14l2 6v5H3z" /><circle cx="7.5" cy="18" r="2.2" /><circle cx="16.5" cy="18" r="2.2" /></>,
  box:      <path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10" />,
  document: <path d="M6 2h8l5 5v15H6zM14 2v5h5" />,
  phone:    <path d="M6 2h12a1 1 0 011 1v18a1 1 0 01-1 1H6a1 1 0 01-1-1V3a1 1 0 011-1zm6 17.5a1.2 1.2 0 100-2.4 1.2 1.2 0 000 2.4z" />,
  bed:      <path d="M2 18V6h2v8h9V9h6a3 3 0 013 3v6h-2v-2H4v2z" />,
  wrench:   <path d="M21 6.5a5 5 0 01-6.6 4.7L6 19.6 4.4 18l8.4-8.4A5 5 0 0117.5 3l-3 3 .5 3.5L18.5 10z" />,
  cart:     <><path d="M2 3h3l3 12h11l2-8H6.5" /><circle cx="9" cy="20" r="1.8" /><circle cx="18" cy="20" r="1.8" /></>,
  envelope: <path d="M3 5h18v14H3zM3 5l9 8 9-8" />,
  desk:     <path d="M2 8h20v3H2zM4 11v9h3v-9zM17 11v9h3v-9z" />,
  // Christmas set: elf (pointed hat + ears), child (smaller person), Santa (hat, pompom, beard); painter is a paintbrush for workshop/artisan roles.
  elf:      <><path d="M7.5 8L12 .8 16.5 8z" /><circle cx="12" cy="12.4" r="3.1" /><path d="M8.9 11.8L4.8 9.8l3.7 4.8zM15.1 11.8l4.1-2-3.7 4.8z" /><path d="M5.5 22.5c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6z" /></>,
  child:    <><circle cx="12" cy="11.5" r="3" /><circle cx="7.4" cy="9.6" r="1.5" /><circle cx="16.6" cy="9.6" r="1.5" /><path d="M7.8 22c0-3.2 1.9-5.8 4.2-5.8s4.2 2.6 4.2 5.8z" /></>,
  santa:    <><path d="M7.2 7.5L12.5 1.8l4.3 5.7z" /><circle cx="12.5" cy="1.8" r="1.5" /><path d="M6.5 8.6h11" fill="none" /><circle cx="12" cy="11.6" r="2.4" fill="none" /><path d="M7.4 14c1.2 1 2.7 1.7 4.6 1.7s3.4-.7 4.6-1.7c0 5.3-1.8 7.8-4.6 7.8S7.4 19.3 7.4 14z" /><path d="M3 23.5c.8-2.6 3-3.8 4.6-4M21 23.5c-.8-2.6-3-3.8-4.6-4" fill="none" /></>,
  painter:  <><path d="M7 14c-1.66 0-3 1.34-3 3 0 1.31-1.16 2-2 2 .92 1.22 2.49 2 4 2 2.21 0 4-1.79 4-4 0-1.66-1.34-3-3-3z" /><path d="M20.71 4.63l-1.34-1.34c-.39-.39-1.02-.39-1.41 0L9 12.25 11.75 15l8.96-8.96c.39-.39.39-1.02 0-1.41z" /></>,
};

export const ENTITY_ICON_KEYS = Object.freeze(Object.keys(P));

export const ENTITY_ICON_LABELS = Object.freeze({
  person: "Person", vehicle: "Vehicle", box: "Box", document: "Document", phone: "Phone",
  bed: "Bed", wrench: "Wrench", cart: "Trolley", envelope: "Message", desk: "Desk",
  elf: "Elf", child: "Child", santa: "Santa", painter: "Painter",
});

/** The icon key if it is one we know, else null (→ caller draws a dot/square). */
export function resolveEntityIconKey(key) {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(P, key) ? key : null;
}

/** Filled glyph in a fixed `size` px box. Renders nothing for an unknown key. */
export function EntityIcon({ iconKey, size = 12, color = "currentColor", opacity = 1, title }) {
  const k = resolveEntityIconKey(iconKey);
  if (!k) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} stroke={color}
      strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round"
      style={{ flexShrink: 0, opacity, display: "block" }} role="img" aria-label={title || k}>
      {title ? <title>{title}</title> : null}
      {P[k]}
    </svg>
  );
}

/** Case-insensitive lookup of a type's icon key in model.entityTypes. */
export function iconKeyForType(entityTypes, typeName) {
  const want = String(typeName || "").trim().toLowerCase();
  if (!want) return null;
  const et = (entityTypes || []).find(t => String(t?.name || "").trim().toLowerCase() === want);
  return resolveEntityIconKey(et?.icon);
}
