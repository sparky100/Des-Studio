// ui/execute/ExecuteSinkNode.jsx — live Sink node for the Execute canvas
// Registered as nodeType "sinkNode" in ExecuteCanvas.
// data.liveData shape: { served, reneged, balked, throughputPerHour, meanSojourn }
// throughputPerHour assumes simulation time unit is minutes: rate = served / clock * 60
import { Handle, Position } from "../shared/xyflow.js";
import { useTheme } from "../shared/ThemeContext.jsx";
import { FONT, SANS } from "../shared/tokens.js";
import { EXEC_CARD_HEIGHT } from "./executeLayout.js";

const fmt = (value, digits = 0) =>
  Number.isFinite(value) && value !== null ? value.toFixed(digits) : "—";

function StatRow({ icon, label, value, color }) {
  const { C } = useTheme();
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
      <span style={{ fontSize: 9, color: color || C.muted, fontFamily: SANS }}>{icon}</span>
      <span style={{
        fontFamily: FONT,
        fontSize: 13,
        fontWeight: 700,
        color: color || C.text,
      }}>
        {value}
      </span>
      <span style={{ fontSize: 9, color: C.muted, fontFamily: SANS }}>{label}</span>
    </div>
  );
}

export function ExecuteSinkNode({ data }) {
  const { C } = useTheme();
  const SINK_COLOR = C.red;
  const live = data.liveData;

  const served    = live?.served   ?? 0;
  const reneged   = live?.reneged  ?? 0;
  const balked    = live?.balked   ?? 0;
  const tph       = live?.throughputPerHour ?? null;
  const sojourn   = live?.meanSojourn       ?? null;

  return (
    <div style={{
      width: 160,
      height: EXEC_CARD_HEIGHT,
      overflow: "hidden",
      background: C.surface,
      border: `1.5px solid ${SINK_COLOR}44`,
      borderLeft: `4px solid ${SINK_COLOR}`,
      borderRadius: 6,
      color: C.text,
      display: "flex",
      flexDirection: "column",
      gap: 5,
      padding: "9px 10px",
      fontFamily: SANS,
      fontSize: 11,
      position: "relative",
    }}>
      <Handle
        type="target"
        position={Position.Left}
        style={{ width: 8, height: 8, background: SINK_COLOR, borderColor: C.bg, pointerEvents: "none" }}
      />

      {/* Type label */}
      <div style={{
        color: SINK_COLOR,
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: 1.2,
        textTransform: "uppercase",
      }}>
        sink
      </div>

      {/* Sink name */}
      <div style={{ fontSize: 12, fontWeight: 700, lineHeight: 1.35, color: C.text }}>
        {data.label}
      </div>

      {live ? (
        <>
          {/* Total served — large, prominent */}
          <div style={{
            display: "flex",
            alignItems: "baseline",
            gap: 6,
            marginTop: 2,
          }}>
            <div style={{
              fontFamily: FONT,
              fontSize: 28,
              fontWeight: 300,
              color: C.served,
              lineHeight: 1,
            }}>
              {served}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
              <span style={{ fontSize: 9, color: C.muted, fontFamily: SANS }}>completed</span>
              {reneged > 0 && (
                <span style={{ fontSize: 9, color: C.reneged, fontFamily: FONT, fontWeight: 700 }}>
                  {reneged} reneged
                </span>
              )}
              {balked > 0 && (
                <span style={{ fontSize: 9, color: C.balked, fontFamily: FONT, fontWeight: 700 }}>
                  {balked} balked
                </span>
              )}
            </div>
          </div>

          {/* Separator */}
          <div style={{ borderTop: `1px solid ${C.border}`, marginTop: 2 }} />

          {/* Throughput and sojourn stats */}
          <StatRow
            icon="⟶"
            value={tph !== null ? fmt(tph, 1) : "—"}
            label="/ hr"
            color={tph !== null ? C.accent : C.muted}
          />
          <StatRow
            icon="◷"
            value={fmt(sojourn)}
            label="mean sojourn"
            color={sojourn !== null ? C.text : C.muted}
          />
        </>
      ) : (
        <div style={{ fontSize: 9, color: C.muted }}>—</div>
      )}
    </div>
  );
}
