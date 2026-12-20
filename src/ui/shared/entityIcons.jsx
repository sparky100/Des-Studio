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
};

export const ENTITY_ICON_KEYS = Object.freeze(Object.keys(P));

export const ENTITY_ICON_LABELS = Object.freeze({
  person: "Person", vehicle: "Vehicle", box: "Box", document: "Document", phone: "Phone",
  bed: "Bed", wrench: "Wrench", cart: "Trolley", envelope: "Message", desk: "Desk",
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
