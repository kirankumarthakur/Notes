import '../../src/design/fonts.css';
import '../../src/design/tokens.css';
import '../../src/design/base.css';
import {
  Copy,
  Download,
  Ellipsis,
  Eraser,
  FilePlus,
  Hand,
  Highlighter,
  Lasso,
  Moon,
  Pen,
  Plus,
  Printer,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  ColorSwatch,
  ColorSwatchGroup,
  Dialog,
  EmptyState,
  IconButton,
  Kbd,
  Menu,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  Popover,
  SegmentedControl,
  Select,
  Slider,
  Spinner,
  Switch,
  TextArea,
  TextField,
  ToastViewport,
  Tooltip,
  createToastStore,
  useMenuTrigger,
  usePopoverTrigger,
} from '../../src/ui';
import type { ColorSwatchOption } from '../../src/ui';
import './gallery.css';

/**
 * The component kit on one page: every primitive in its states, in both themes. It is what
 * `e2e/ui-harness.spec.ts` drives, and what to look at after changing a token or a component.
 */

type Theme = 'light' | 'dark';
type Paper = 'plain' | 'ruled' | 'grid' | 'dots';
type Tool = 'text' | 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'hand';

const INK_COLORS: readonly ColorSwatchOption[] = [
  { value: '#1c1b19', label: 'Black' },
  { value: '#6b6963', label: 'Grey' },
  { value: '#d4342c', label: 'Red' },
  { value: '#e8730c', label: 'Orange' },
  { value: '#e6b800', label: 'Yellow' },
  { value: '#23804a', label: 'Green' },
  { value: '#2b4acb', label: 'Blue' },
  { value: '#7b3fc4', label: 'Purple' },
];

const TOOLS = [
  { tool: 'text', label: 'Text', icon: Type, shortcut: 'T' },
  { tool: 'pen', label: 'Pen', icon: Pen, shortcut: 'P' },
  { tool: 'highlighter', label: 'Highlighter', icon: Highlighter, shortcut: 'H' },
  { tool: 'eraser', label: 'Eraser', icon: Eraser, shortcut: 'E' },
  { tool: 'lasso', label: 'Lasso', icon: Lasso, shortcut: 'L' },
  { tool: 'hand', label: 'Hand', icon: Hand, shortcut: 'Space' },
] as const;

const toasts = createToastStore();

function initialTheme(): Theme {
  return new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
}

function Section(props: { title: string; isWide?: boolean; children: ReactNode }) {
  return (
    <section
      className={props.isWide === true ? 'gallery-section gallery-section-wide' : 'gallery-section'}
      aria-label={props.title}
    >
      <h2 className="gallery-section-title">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Gallery() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [lastAction, setLastAction] = useState('none');

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  return (
    <div className="gallery">
      <header className="gallery-header">
        <h1 className="gallery-title">
          Component kit
          <span className="gallery-title-note">
            Last action: <output data-testid="last-action">{lastAction}</output>
          </span>
        </h1>
        <SegmentedControl
          label="Theme"
          value={theme}
          onValueChange={setTheme}
          options={[
            { value: 'light', label: 'Light', icon: Sun },
            { value: 'dark', label: 'Dark', icon: Moon },
          ]}
        />
      </header>
      <main className="gallery-sections">
        <ButtonSection onAction={setLastAction} />
        <IconButtonSection onAction={setLastAction} />
        <PopoverSection />
        <MenuSection onAction={setLastAction} />
        <DialogSection onAction={setLastAction} />
        <ToastSection onAction={setLastAction} />
        <FieldSection />
        <ChoiceSection />
        <ColorSection />
        <SmallPartsSection />
        <EmptyStateSection onAction={setLastAction} />
        <TypographySection />
      </main>
      <ToastViewport store={toasts} />
    </div>
  );
}

interface ActionProps {
  readonly onAction: (action: string) => void;
}

function ButtonSection({ onAction }: ActionProps) {
  return (
    <Section title="Button">
      <div className="gallery-row">
        <Button variant="primary" onClick={() => onAction('primary')}>
          Create notebook
        </Button>
        <Button onClick={() => onAction('secondary')}>Open folder</Button>
        <Button variant="ghost" onClick={() => onAction('ghost')}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => onAction('danger')}>
          Delete permanently
        </Button>
      </div>
      <div className="gallery-row">
        <Button variant="primary" icon={Plus}>
          New page
        </Button>
        <Button icon={Download}>Export archive</Button>
        <Button variant="ghost" icon={RefreshCw}>
          Retry
        </Button>
        <Button variant="danger" icon={Trash2}>
          Empty trash
        </Button>
      </div>
      <div className="gallery-row">
        <Button variant="primary" disabled>
          Disabled
        </Button>
        <Button disabled>Disabled</Button>
        <Button variant="primary" isBusy onClick={() => onAction('busy')}>
          Joining
        </Button>
        <Button isBusy>Syncing</Button>
      </div>
    </Section>
  );
}

function IconButtonSection({ onAction }: ActionProps) {
  const [tool, setTool] = useState<Tool>('pen');
  const [isFingerDrawing, setIsFingerDrawing] = useState(false);
  return (
    <Section title="Icon button and tooltip">
      <div className="gallery-row">
        <div className="gallery-toolbar" role="toolbar" aria-label="Tools">
          {TOOLS.map((entry) => (
            <IconButton
              key={entry.tool}
              label={entry.label}
              icon={entry.icon}
              shortcut={entry.shortcut}
              isPressed={tool === entry.tool}
              onClick={() => {
                setTool(entry.tool);
                onAction(`tool ${entry.tool}`);
              }}
            />
          ))}
          <span className="gallery-toolbar-divider" />
          <IconButton
            label="Undo"
            icon={Undo2}
            shortcut="Ctrl+Z"
            onClick={() => onAction('undo')}
          />
          <IconButton label="Redo" icon={Redo2} shortcut="Ctrl+Shift+Z" disabled />
        </div>
      </div>
      <div className="gallery-row">
        <IconButton label="Settings" icon={Settings} variant="secondary" tooltipSide="top" />
        <IconButton
          label="Finger draws"
          icon={Hand}
          isPressed={isFingerDrawing}
          onClick={() => setIsFingerDrawing((wasOn) => !wasOn)}
        />
        <Tooltip content="Synced 2 minutes ago · 14 kB moved">
          <Button variant="ghost">Synced</Button>
        </Tooltip>
      </div>
      <p className="gallery-caption">
        Tooltips follow a resting mouse or pen and keyboard focus; never touch.
      </p>
    </Section>
  );
}

function PopoverSection() {
  const options = usePopoverTrigger();
  const edge = usePopoverTrigger();
  const [color, setColor] = useState('#2b4acb');
  const [widthPx, setWidthPx] = useState(2.5);
  const [isUnderText, setIsUnderText] = useState(false);
  return (
    <Section title="Popover">
      <div className="gallery-row">
        <Button {...options.triggerProps} icon={Pen}>
          Pen options
        </Button>
      </div>
      <Popover {...options.popoverProps} label="Pen options">
        <div className="gallery-popover-content">
          <ColorSwatchGroup
            label="Ink colour"
            colors={INK_COLORS}
            value={color}
            onValueChange={setColor}
            customColorLabel="Custom colour"
          />
          <Slider
            label="Width"
            min={0.5}
            max={8}
            step={0.5}
            value={widthPx}
            onValueChange={setWidthPx}
            formatValue={(value) => `${value.toFixed(1)} px`}
          />
          <Switch
            label="Draw under text"
            layout="row"
            isChecked={isUnderText}
            onCheckedChange={setIsUnderText}
          />
        </div>
      </Popover>
      <div className="gallery-row gallery-row-end">
        <Button {...edge.triggerProps}>At the edge</Button>
      </div>
      <Popover {...edge.popoverProps} label="Edge notice" side="right">
        <div className="gallery-popover-content">
          <p className="gallery-caption">
            Asked to open to the right, where there is no room: it flips or shifts to stay on
            screen.
          </p>
          <div className="gallery-row gallery-row-end">
            <Button variant="primary" onClick={edge.close}>
              Got it
            </Button>
          </div>
        </div>
      </Popover>
    </Section>
  );
}

function MenuSection({ onAction }: ActionProps) {
  const more = useMenuTrigger();
  const add = useMenuTrigger();
  const [paper, setPaper] = useState<Paper>('ruled');
  const [isLocked, setIsLocked] = useState(false);
  const [contextPoint, setContextPoint] = useState<{ left: number; top: number } | null>(null);
  const papers: readonly { value: Paper; label: string }[] = [
    { value: 'plain', label: 'Plain' },
    { value: 'ruled', label: 'Ruled' },
    { value: 'grid', label: 'Grid' },
    { value: 'dots', label: 'Dots' },
  ];
  return (
    <Section title="Menu">
      <div className="gallery-row">
        <IconButton {...more.triggerProps} label="More" icon={Ellipsis} variant="secondary" />
        <Button {...add.triggerProps} icon={Plus}>
          Add
        </Button>
      </div>
      <Menu {...more.menuProps} label="Page actions">
        <MenuItem icon={Copy} shortcut="Ctrl+D" onSelect={() => onAction('duplicate')}>
          Duplicate
        </MenuItem>
        <MenuItem icon={Download} onSelect={() => onAction('export')}>
          Export as Markdown
        </MenuItem>
        <MenuItem icon={Printer} shortcut="Ctrl+P" isDisabled>
          Print
        </MenuItem>
        <MenuSeparator />
        <MenuGroup label="Paper">
          {papers.map((entry) => (
            <MenuItem
              key={entry.value}
              checkType="radio"
              isChecked={paper === entry.value}
              onSelect={() => {
                setPaper(entry.value);
                onAction(`paper ${entry.value}`);
              }}
            >
              {entry.label}
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem
          isChecked={isLocked}
          keepsMenuOpen
          onSelect={() => setIsLocked((wasLocked) => !wasLocked)}
        >
          Lock page
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={Trash2} tone="danger" onSelect={() => onAction('trash')}>
          Move to trash
        </MenuItem>
      </Menu>
      <Menu {...add.menuProps} label="Add">
        <MenuItem onSelect={() => onAction('new page')}>New page</MenuItem>
        <MenuItem onSelect={() => onAction('new section')}>New section</MenuItem>
      </Menu>
      <div
        className="gallery-well"
        data-testid="context-area"
        onContextMenu={(event) => {
          event.preventDefault();
          setContextPoint({ left: event.clientX, top: event.clientY });
        }}
      >
        <EmptyState
          headingLevel={3}
          title="Context menu"
          text="Right-click or long-press here: a menu anchored to a point."
        />
      </div>
      <Menu
        isOpen={contextPoint !== null}
        onClose={() => setContextPoint(null)}
        anchor={{ left: contextPoint?.left ?? 0, top: contextPoint?.top ?? 0, width: 0, height: 0 }}
        label="Context"
        initialFocus="menu"
      >
        <MenuItem icon={FilePlus} onSelect={() => onAction('context new page')}>
          New page here
        </MenuItem>
        <MenuItem onSelect={() => onAction('context rename')} shortcut="F2">
          Rename
        </MenuItem>
      </Menu>
    </Section>
  );
}

function DialogSection({ onAction }: ActionProps) {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [name, setName] = useState('Lecture notes');
  const [paper, setPaper] = useState<Paper>('ruled');
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  const syncMenu = useMenuTrigger();
  return (
    <Section title="Dialog">
      <div className="gallery-row">
        <Button icon={Trash2} onClick={() => setIsConfirmOpen(true)}>
          Empty trash…
        </Button>
        <Button icon={Settings} onClick={() => setIsSettingsOpen(true)}>
          Settings…
        </Button>
      </div>
      <Dialog
        isOpen={isConfirmOpen}
        onClose={() => setIsConfirmOpen(false)}
        role="alertdialog"
        size="sm"
        title="Empty the trash?"
        description="3 pages and 1 section will be deleted permanently. This cannot be undone."
        actions={
          <>
            <Button onClick={() => setIsConfirmOpen(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                setIsConfirmOpen(false);
                onAction('trash emptied');
              }}
            >
              Empty trash
            </Button>
          </>
        }
      />
      <Dialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        title="Settings"
        hasCloseButton
        actions={
          <Button variant="primary" onClick={() => setIsSettingsOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="gallery-stack">
          <TextField label="Notebook name" value={name} onValueChange={setName} />
          <Select
            label="Default paper"
            value={paper}
            onValueChange={(value) => setPaper(value as Paper)}
          >
            <option value="plain">Plain</option>
            <option value="ruled">Ruled</option>
            <option value="grid">Grid</option>
            <option value="dots">Dots</option>
          </Select>
          <div className="gallery-row">
            <SegmentedControl
              label="Theme"
              value={theme}
              onValueChange={setTheme}
              options={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />
            <IconButton {...syncMenu.triggerProps} label="Sync actions" icon={Ellipsis} />
          </div>
          <Menu {...syncMenu.menuProps} label="Sync actions">
            <MenuItem icon={RefreshCw} onSelect={() => onAction('sync now')}>
              Sync now
            </MenuItem>
            <MenuItem icon={Download} onSelect={() => onAction('export archive')}>
              Export archive
            </MenuItem>
          </Menu>
        </div>
      </Dialog>
    </Section>
  );
}

function ToastSection({ onAction }: ActionProps) {
  return (
    <Section title="Toast">
      <div className="gallery-row">
        <Button onClick={() => toasts.show({ title: 'Page exported as Markdown' })}>Neutral</Button>
        <Button
          onClick={() =>
            toasts.show({
              tone: 'success',
              title: 'Archive imported',
              text: '42 pages, 3 sections.',
            })
          }
        >
          Success
        </Button>
        <Button
          onClick={() =>
            toasts.show({
              tone: 'warning',
              title: 'Image is very large',
              text: 'It was scaled down to 4096 px to keep the page fast.',
            })
          }
        >
          Warning
        </Button>
        <Button
          onClick={() =>
            toasts.show({
              tone: 'danger',
              title: 'Couldn’t read the archive',
              text: 'The file is damaged or not an Inkleaf archive. Try exporting it again.',
              durationMs: 0,
            })
          }
        >
          Error, stays
        </Button>
      </div>
      <div className="gallery-row">
        <Button
          onClick={() =>
            toasts.show({
              title: 'Page moved to trash',
              action: { label: 'Undo', onAction: () => onAction('toast undo') },
            })
          }
        >
          With action
        </Button>
        <Button onClick={() => toasts.show({ title: 'Gone in a moment', durationMs: 1200 })}>
          Short-lived
        </Button>
        <Button variant="ghost" onClick={() => toasts.clear()}>
          Clear all
        </Button>
      </div>
      <p className="gallery-caption">
        Time stops while the pointer rests on a toast or focus is inside one.
      </p>
    </Section>
  );
}

function FieldSection() {
  const [serverUrl, setServerUrl] = useState('sync.example');
  const [query, setQuery] = useState('');
  const [macros, setMacros] = useState('\\newcommand{\\R}{\\mathbb{R}}');
  const [syntax, setSyntax] = useState('latex');
  return (
    <Section title="Text field, text area, select" isWide>
      <div className="gallery-columns">
        <TextField label="Notebook name" defaultValue="Lecture notes" />
        <TextField
          label="Access token"
          type="password"
          placeholder="Paste the token"
          hint="Stored only on this device."
        />
        <TextField
          label="Server URL"
          value={serverUrl}
          onValueChange={setServerUrl}
          error="Enter a full address, starting with https://"
        />
        <TextField
          label="Search"
          isLabelHidden
          type="search"
          leadingIcon={Search}
          placeholder="Search pages"
          value={query}
          onValueChange={setQuery}
        />
        <TextField label="Replica id" defaultValue="k3v9-77qd-p0mz" disabled />
        <Select
          label="Default math syntax"
          value={syntax}
          onValueChange={setSyntax}
          hint="Used by new text blocks."
        >
          <option value="latex">LaTeX</option>
          <option value="typst">Typst</option>
        </Select>
        <TextArea
          label="LaTeX macros"
          isMonospace
          value={macros}
          onValueChange={setMacros}
          hint="One definition per line."
        />
        <TextArea label="Note" placeholder="Anything worth remembering" />
      </div>
    </Section>
  );
}

function ChoiceSection() {
  const [widthPx, setWidthPx] = useState(3);
  const [opacity, setOpacity] = useState(40);
  const [isOn, setIsOn] = useState(true);
  const [isOff, setIsOff] = useState(false);
  const [eraser, setEraser] = useState<'stroke' | 'precise'>('stroke');
  const [paper, setPaper] = useState<Paper>('grid');
  const [tool, setTool] = useState<'pen' | 'highlighter' | 'eraser'>('pen');
  return (
    <Section title="Slider, switch, segmented control">
      <Slider
        label="Width"
        min={0.5}
        max={8}
        step={0.5}
        value={widthPx}
        onValueChange={setWidthPx}
        formatValue={(value) => `${value.toFixed(1)} px`}
      />
      <Slider label="Opacity" value={opacity} onValueChange={setOpacity} disabled />
      <div className="gallery-row">
        <Switch label="Finger draws" isChecked={isOn} onCheckedChange={setIsOn} />
        <Switch label="Off" isChecked={isOff} onCheckedChange={setIsOff} />
        <Switch label="Disabled" isChecked={false} onCheckedChange={() => {}} disabled />
      </div>
      <Switch
        label="Draw under text"
        hint="Strokes go beneath text blocks, like a highlighter."
        layout="row"
        isChecked={isOff}
        onCheckedChange={setIsOff}
      />
      <div className="gallery-row">
        <SegmentedControl
          label="Eraser mode"
          value={eraser}
          onValueChange={setEraser}
          options={[
            { value: 'stroke', label: 'Stroke' },
            { value: 'precise', label: 'Precise' },
          ]}
        />
        <SegmentedControl
          label="Tool"
          value={tool}
          onValueChange={setTool}
          options={[
            { value: 'pen', label: 'Pen', icon: Pen, isLabelHidden: true },
            { value: 'highlighter', label: 'Highlighter', icon: Highlighter, isLabelHidden: true },
            { value: 'eraser', label: 'Eraser', icon: Eraser, isLabelHidden: true },
          ]}
        />
      </div>
      <SegmentedControl
        label="Paper"
        isFullWidth
        value={paper}
        onValueChange={setPaper}
        options={[
          { value: 'plain', label: 'Plain' },
          { value: 'ruled', label: 'Ruled' },
          { value: 'grid', label: 'Grid' },
          { value: 'dots', label: 'Dots', isDisabled: true },
        ]}
      />
    </Section>
  );
}

function ColorSection() {
  const [color, setColor] = useState('#d4342c');
  const [custom, setCustom] = useState('#0e9aa7');
  return (
    <Section title="Colour swatch">
      <ColorSwatchGroup
        label="Ink colour"
        colors={INK_COLORS}
        value={color}
        onValueChange={setColor}
      />
      <ColorSwatchGroup
        label="Highlighter colour"
        colors={INK_COLORS.slice(2, 6)}
        value={custom}
        onValueChange={setCustom}
        customColorLabel="Custom colour"
      />
      <div className="gallery-row">
        <ColorSwatch color="#2b4acb" label="Blue" />
        <ColorSwatch color="#ffffff" label="White" isSelected />
        <ColorSwatch color="#1c1b19" label="Black" isSelected={false} />
        <ColorSwatch color="#23804a" label="Green" disabled />
      </div>
    </Section>
  );
}

function SmallPartsSection() {
  return (
    <Section title="Spinner, keys">
      <div className="gallery-row">
        <Spinner label="Loading" />
        <Spinner size="lg" label="Loading the notebook" />
        <span className="gallery-row">
          <Spinner />
          Syncing…
        </span>
      </div>
      <div className="gallery-row">
        <span>
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </span>
        <span>
          <Kbd>⌘</Kbd>
          <Kbd>⇧</Kbd>
          <Kbd>Z</Kbd>
        </span>
        <span>
          <Kbd>F2</Kbd>
        </span>
        <span>
          <Kbd>Space</Kbd>
        </span>
      </div>
    </Section>
  );
}

function EmptyStateSection({ onAction }: ActionProps) {
  return (
    <Section title="Empty state">
      <EmptyState
        icon={Trash2}
        headingLevel={3}
        title="The trash is empty"
        text="Pages and sections you delete stay here until you empty the trash."
      />
      <EmptyState
        icon={Search}
        headingLevel={3}
        title="No pages match “fourier”"
        text="Search looks at titles and text. Ink is not searched."
        action={
          <Button variant="primary" icon={Plus} onClick={() => onAction('empty-state action')}>
            New page
          </Button>
        }
      />
    </Section>
  );
}

function TypographySection() {
  return (
    <Section title="Document type">
      <h3 className="gallery-document-heading">Fourier series</h3>
      <p className="gallery-document-sample" data-testid="document-sample">
        A periodic function can be written as a sum of sines and cosines. The coefficients are
        integrals over one period — <code className="gallery-document-code">a_n</code> and{' '}
        <code className="gallery-document-code">b_n</code>.
      </p>
      <p className="gallery-caption">
        Inter Variable for text and JetBrains Mono Variable for code, bundled so that lines break
        the same on every device.
      </p>
    </Section>
  );
}

const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('index.html is missing the #root element');
}
createRoot(rootElement).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
