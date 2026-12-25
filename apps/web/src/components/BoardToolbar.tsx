import type { Tool } from '../canvas/types';

export const STICKY_COLORS = [
  '#FEF08A',
  '#BBF7D0',
  '#DBEAFE',
  '#FECACA',
  '#E9D5FF',
  '#FED7AA',
  '#FFFFFF',
];

export const TOOL_BUTTONS: Array<{ tool: Tool; label: string; key: string }> = [
  { tool: 'select', label: 'Select', key: 'V' },
  { tool: 'hand', label: 'Hand', key: 'H' },
  { tool: 'sticky', label: 'Sticky', key: 'S' },
  { tool: 'rect', label: 'Rect', key: 'R' },
  { tool: 'ellipse', label: 'Ellipse', key: 'O' },
  { tool: 'text', label: 'Text', key: 'T' },
  { tool: 'connector', label: 'Arrow', key: 'C' },
  { tool: 'frame', label: 'Frame', key: 'F' },
];

interface BoardToolbarProps {
  tool: Tool;
  onSelectTool: (tool: Tool) => void;
  selectedCount: number;
  selectedColor: string;
  onApplyColor: (color: string) => void;
  onReorderLayer: (direction: 'up' | 'down') => void;
  onDeleteSelected: () => void;
}

export function BoardToolbar({
  tool,
  onSelectTool,
  selectedCount,
  selectedColor,
  onApplyColor,
  onReorderLayer,
  onDeleteSelected,
}: BoardToolbarProps) {
  return (
    <>
      {/* Left Toolbar */}
      <div
        className="floating-panel"
        style={{
          position: 'fixed',
          left: 12,
          top: '50%',
          transform: 'translateY(-50%)',
          padding: 6,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          zIndex: 20,
        }}
      >
        {TOOL_BUTTONS.map((btn) => (
          <button
            key={btn.tool}
            className={`icon-btn ${tool === btn.tool ? 'active' : ''}`}
            onClick={() => onSelectTool(btn.tool)}
            title={`${btn.label} (${btn.key})`}
            style={{ justifyContent: 'space-between', minWidth: 88 }}
          >
            <span>{btn.label}</span>
            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{btn.key}</span>
          </button>
        ))}
      </div>

      {/* Selection Bar */}
      {selectedCount > 0 && (
        <div
          className="floating-panel"
          style={{
            position: 'fixed',
            bottom: 18,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 12px',
            zIndex: 20,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600 }}>{selectedCount} selected</span>
          {STICKY_COLORS.map((c) => (
            <button
              key={c}
              onClick={() => onApplyColor(c)}
              style={{
                width: 20,
                height: 20,
                borderRadius: '50%',
                border: selectedColor === c ? '2px solid #2563eb' : '1px solid #cbd5e1',
                background: c,
              }}
              aria-label={`Color ${c}`}
            />
          ))}
          <button
            className="icon-btn"
            style={{ height: 28, padding: '0 8px' }}
            onClick={() => onReorderLayer('up')}
            title="Bring Forward (move up)"
          >
            ↑ Up
          </button>
          <button
            className="icon-btn"
            style={{ height: 28, padding: '0 8px' }}
            onClick={() => onReorderLayer('down')}
            title="Send Backward (move down)"
          >
            ↓ Down
          </button>
          <button
            className="icon-btn"
            style={{ color: 'var(--danger)' }}
            onClick={onDeleteSelected}
          >
            Delete
          </button>
        </div>
      )}
    </>
  );
}
