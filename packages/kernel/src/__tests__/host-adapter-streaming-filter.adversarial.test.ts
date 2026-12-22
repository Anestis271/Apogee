import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter } from '@apogee/kernel';

function makeMutationRecord(init: {
  type: 'childList' | 'attributes' | 'characterData';
  target: Node | null | undefined;
  addedNodes?: Node[] | undefined;
  removedNodes?: Node[] | undefined;
  attributeName?: string | null;
}): MutationRecord {
  return {
    type: init.type,
    target: init.target as Node,
    addedNodes: (init.addedNodes ?? []) as unknown as NodeList,
    removedNodes: (init.removedNodes ?? []) as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: init.attributeName ?? null,
    attributeNamespace: null,
    oldValue: null,
  };
}

interface StructuralFixture {
  readonly label: string;
  readonly create: () => Element;
}

const STRUCTURAL_FIXTURES: readonly StructuralFixture[] = [
  {
    label: '[data-testid="step-plan"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'step-plan');
      return el;
    },
  },
  {
    label: '[data-testid="changed-files-card"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'changed-files-card');
      return el;
    },
  },
  {
    label: '[data-testid="artifact-card"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'artifact-card');
      return el;
    },
  },
  {
    label: '[data-testid="bubble-artifact-card"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'bubble-artifact-card');
      return el;
    },
  },
  {
    label: '[data-testid="user-message-bubble"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'user-message-bubble');
      return el;
    },
  },
  {
    label: '.bg-background',
    create: () => {
      const el = document.createElement('div');
      el.className = 'bg-background rounded-md';
      return el;
    },
  },
  {
    label: 'iframe',
    create: () => document.createElement('iframe'),
  },
  {
    label: '[role="dialog"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('role', 'dialog');
      return el;
    },
  },
  {
    label: '[role="alertdialog"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('role', 'alertdialog');
      return el;
    },
  },
  {
    label: '[role="menu"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('role', 'menu');
      return el;
    },
  },
  {
    label: '[role="listbox"]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('role', 'listbox');
      return el;
    },
  },
  {
    label: '[data-popover-popup]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-popover-popup', '');
      return el;
    },
  },
  {
    label: '[data-hover-card-popup]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-hover-card-popup', '');
      return el;
    },
  },
  {
    label: '[data-select-popup]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-select-popup', '');
      return el;
    },
  },
  {
    label: '[data-apogee-glass-role]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-apogee-glass-role', 'artifact-card');
      return el;
    },
  },
  {
    label: '[data-apogee-gpu-glass-host]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-apogee-gpu-glass-host', '1');
      return el;
    },
  },
  {
    label: '[data-apogee-stage-clear]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-apogee-stage-clear', '1');
      return el;
    },
  },
  {
    label: '[data-apogee-glass-overflow-unlock]',
    create: () => {
      const el = document.createElement('div');
      el.setAttribute('data-apogee-glass-overflow-unlock', '1');
      return el;
    },
  },
];

describe('Adversarial: HostAdapter streaming mutation filtering (isStreamingTextMutationTarget & isIgnorableStreamingMutationRecord)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ==========================================================================
  // 1. isStreamingTextMutationTarget
  // ==========================================================================

  describe('1. isStreamingTextMutationTarget(node)', () => {
    it('identifies [data-markdown-root] (root and deeply nested text/<p>/<span>/<li>/<h3>/<a>/<table>/comment) plus all 7 sibling streaming-text containers', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      document.body.appendChild(agentResp);

      // [data-markdown-root] rich subtree
      const mdRoot = document.createElement('div');
      mdRoot.setAttribute('data-markdown-root', '');
      const h3 = document.createElement('h3');
      const h3Text = document.createTextNode('Heading');
      h3.appendChild(h3Text);

      const p = document.createElement('p');
      const span = document.createElement('span');
      const a = document.createElement('a');
      a.href = '#ref';
      const aText = document.createTextNode('link');
      a.appendChild(aText);
      span.appendChild(a);
      p.appendChild(span);

      const ul = document.createElement('ul');
      const li = document.createElement('li');
      const liText = document.createTextNode('bullet');
      const liComment = document.createComment('react-text');
      li.append(liText, liComment);
      ul.appendChild(li);

      const table = document.createElement('table');
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      const tdText = document.createTextNode('cell');
      td.appendChild(tdText);
      tr.appendChild(td);
      table.appendChild(tr);

      mdRoot.append(h3, p, ul, table);
      agentResp.appendChild(mdRoot);

      for (const [name, node] of [
        ['mdRoot', mdRoot],
        ['h3', h3],
        ['h3Text', h3Text],
        ['p', p],
        ['span', span],
        ['a', a],
        ['aText', aText],
        ['li', li],
        ['liText', liText],
        ['liComment', liComment],
        ['table', table],
        ['td', td],
        ['tdText', tdText],
      ] as const) {
        expect(host.isStreamingTextMutationTarget(node), `mdRoot/${name}`).toBe(true);
      }

      // All remaining STREAMING_TEXT_SEL containers + nested child element + nested text node
      const containerSpecs: Array<[string, () => HTMLElement]> = [
        [
          '[data-testid="tool-group-elapsed"]',
          () => {
            const el = document.createElement('span');
            el.setAttribute('data-testid', 'tool-group-elapsed');
            return el;
          },
        ],
        [
          '[data-testid="planner-response-text"]',
          () => {
            const el = document.createElement('div');
            el.setAttribute('data-testid', 'planner-response-text');
            return el;
          },
        ],
        [
          '.rendered-markdown',
          () => {
            const el = document.createElement('div');
            el.className = 'rendered-markdown text-sm';
            return el;
          },
        ],
        [
          '.prose',
          () => {
            const el = document.createElement('article');
            el.className = 'prose prose-invert';
            return el;
          },
        ],
        ['pre', () => document.createElement('pre')],
        ['code', () => document.createElement('code')],
        [
          '.monaco-editor',
          () => {
            const el = document.createElement('div');
            el.className = 'monaco-editor vs-dark';
            return el;
          },
        ],
      ];

      for (const [label, createContainer] of containerSpecs) {
        const container = createContainer();
        const nestedSpan = document.createElement('span');
        const nestedText = document.createTextNode('streaming token');
        nestedSpan.appendChild(nestedText);
        container.appendChild(nestedSpan);
        agentResp.appendChild(container);

        expect(host.isStreamingTextMutationTarget(container), `${label} root`).toBe(true);
        expect(host.isStreamingTextMutationTarget(nestedSpan), `${label} child span`).toBe(true);
        expect(host.isStreamingTextMutationTarget(nestedText), `${label} nested text`).toBe(true);
      }
    });

    it('rejects non-streaming elements, plain [data-testid="agent-response"] wrappers, and lookalike/prefix selectors', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      const plainRow = document.createElement('div');
      const plainText = document.createTextNode('Thought for 2s');
      plainRow.appendChild(plainText);

      // Lookalike / spoofed classes and attributes that must NOT match
      const lookalikeProse = document.createElement('div');
      lookalikeProse.className = 'prose-container my-prose';
      const lookalikeMd = document.createElement('div');
      lookalikeMd.className = 'rendered-markdown-wrapper';
      const lookalikeElapsed = document.createElement('span');
      lookalikeElapsed.setAttribute('data-testid', 'tool-group-elapsed-container');
      const lookalikeMonaco = document.createElement('div');
      lookalikeMonaco.className = 'monaco-editor-host';
      const customCodeTag = document.createElement('code-block');
      const customPreTag = document.createElement('pre-wrap');

      const sidebar = document.createElement('aside');
      sidebar.setAttribute('data-testid', 'sidebar');
      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      const composer = document.createElement('div');
      composer.className = 'surface-composer-card';

      agentResp.append(
        plainRow,
        lookalikeProse,
        lookalikeMd,
        lookalikeElapsed,
        lookalikeMonaco,
        customCodeTag,
        customPreTag
      );
      document.body.append(agentResp, sidebar, bubble, composer);

      for (const [label, node] of [
        ['document', document],
        ['documentElement', document.documentElement],
        ['body', document.body],
        ['agent-response root', agentResp],
        ['plain div inside agent-response', plainRow],
        ['plain text inside agent-response', plainText],
        ['lookalike .prose-container', lookalikeProse],
        ['lookalike .rendered-markdown-wrapper', lookalikeMd],
        ['lookalike tool-group-elapsed-container', lookalikeElapsed],
        ['lookalike .monaco-editor-host', lookalikeMonaco],
        ['custom <code-block>', customCodeTag],
        ['custom <pre-wrap>', customPreTag],
        ['sidebar', sidebar],
        ['user-message-bubble', bubble],
        ['composer', composer],
      ] as const) {
        expect(host.isStreamingTextMutationTarget(node), `must reject ${label}`).toBe(false);
      }
    });
  });

  // ==========================================================================
  // 2. Pure non-structural churn inside [data-testid="agent-response"]
  // ==========================================================================

  describe('2. Pure non-structural streaming churn inside [data-testid="agent-response"]', () => {
    it('returns true for text, comments, and benign <div>/<p>/<span>/<button>/<svg> thinking/tool-status rows added or removed inside [data-testid="agent-response"]', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      const toolGroup = document.createElement('div');
      toolGroup.className = 'tool-group flex flex-col gap-1';
      agentResp.appendChild(toolGroup);
      document.body.appendChild(agentResp);

      const textNode = document.createTextNode('Analyzing workspace...');
      const commentNode = document.createComment('status-marker');

      const thinkingRow = document.createElement('div');
      thinkingRow.className = 'thinking-row flex items-center';
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      svg.appendChild(path);
      const labelSpan = document.createElement('span');
      labelSpan.textContent = 'Thought for 4s';
      const detailP = document.createElement('p');
      detailP.textContent = 'Checking files';
      toggleBtn.append(svg, labelSpan);
      thinkingRow.append(toggleBtn, detailP);

      const removedRow = document.createElement('div');
      const removedSpan = document.createElement('span');
      removedSpan.textContent = 'Running grep...';
      removedRow.appendChild(removedSpan);

      // Direct childList on [data-testid="agent-response"]
      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: agentResp,
            addedNodes: [textNode, commentNode, thinkingRow],
            removedNodes: [removedRow],
          })
        )
      ).toBe(true);

      // Nested childList inside toolGroup wrapper inside [data-testid="agent-response"]
      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: toolGroup,
            addedNodes: [thinkingRow],
          })
        )
      ).toBe(true);

      // Pure removal of benign nodes inside [data-testid="agent-response"]
      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: toolGroup,
            removedNodes: [removedRow, textNode, commentNode],
          })
        )
      ).toBe(true);

      // Empty addedNodes & removedNodes inside [data-testid="agent-response"]
      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: agentResp,
            addedNodes: [],
            removedNodes: [],
          })
        )
      ).toBe(true);
    });

    it('returns true for characterData and attributes mutations strictly inside STREAMING_TEXT_SEL', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      const mdRoot = document.createElement('div');
      mdRoot.setAttribute('data-markdown-root', '');
      const p = document.createElement('p');
      const pText = document.createTextNode('token');
      p.appendChild(pText);
      mdRoot.appendChild(p);

      const elapsed = document.createElement('span');
      elapsed.setAttribute('data-testid', 'tool-group-elapsed');
      const elapsedText = document.createTextNode('1.2s');
      elapsed.appendChild(elapsedText);

      const code = document.createElement('code');
      const tok = document.createElement('span');
      code.appendChild(tok);

      agentResp.append(mdRoot, elapsed, code);
      document.body.appendChild(agentResp);

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'characterData',
            target: pText,
          })
        )
      ).toBe(true);

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'characterData',
            target: elapsedText,
          })
        )
      ).toBe(true);

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'attributes',
            target: elapsed,
            attributeName: 'class',
          })
        )
      ).toBe(true);

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'attributes',
            target: tok,
            attributeName: 'class',
          })
        )
      ).toBe(true);
    });
  });

  // ==========================================================================
  // 3. Structural trap rejection inside [data-testid="agent-response"]
  // ==========================================================================

  describe('3. Structural & managed-node traps inside [data-testid="agent-response"] MUST return false', () => {
    it.each(STRUCTURAL_FIXTURES)(
      'returns false when $label is added or removed directly, nested in a wrapper, or mixed with benign nodes inside [data-testid="agent-response"]',
      ({ label, create }) => {
        const agentResp = document.createElement('div');
        agentResp.setAttribute('data-testid', 'agent-response');
        const innerContainer = document.createElement('div');
        agentResp.appendChild(innerContainer);
        document.body.appendChild(agentResp);

        const wrapDeep = (node: Element): HTMLDivElement => {
          const outer = document.createElement('div');
          const mid = document.createElement('section');
          const benignBefore = document.createElement('span');
          benignBefore.textContent = 'benign';
          mid.append(benignBefore, node);
          outer.appendChild(mid);
          return outer;
        };

        const benignText = document.createTextNode('noise');
        const benignDiv = document.createElement('div');
        benignDiv.textContent = 'status';

        // 1. Direct match in addedNodes (mixed with benign nodes first)
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: innerContainer,
              addedNodes: [benignText, benignDiv, create()],
            })
          ),
          `${label}: direct addedNodes`
        ).toBe(false);

        // 2. Deeply nested match in addedNodes
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: innerContainer,
              addedNodes: [wrapDeep(create())],
            })
          ),
          `${label}: nested addedNodes`
        ).toBe(false);

        // 3. Direct match in removedNodes (detached node)
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: innerContainer,
              removedNodes: [benignText, create()],
            })
          ),
          `${label}: direct removedNodes`
        ).toBe(false);

        // 4. Deeply nested match in removedNodes (detached subtree)
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: innerContainer,
              removedNodes: [wrapDeep(create())],
            })
          ),
          `${label}: nested removedNodes`
        ).toBe(false);
      }
    );

    it('returns false when structural or managed nodes are added or removed inside [data-markdown-root] within [data-testid="agent-response"]', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      const mdRoot = document.createElement('div');
      mdRoot.setAttribute('data-markdown-root', '');
      agentResp.appendChild(mdRoot);
      document.body.appendChild(agentResp);

      for (const { label, create } of STRUCTURAL_FIXTURES) {
        const wrapper = document.createElement('div');
        wrapper.appendChild(create());

        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: mdRoot,
              addedNodes: [wrapper],
            })
          ),
          `${label}: added inside [data-markdown-root]`
        ).toBe(false);

        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target: mdRoot,
              removedNodes: [create()],
            })
          ),
          `${label}: removed inside [data-markdown-root]`
        ).toBe(false);
      }
    });

    it('rejects SVG elements carrying structural attributes or classes inside [data-testid="agent-response"]', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      document.body.appendChild(agentResp);

      const svgManaged = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svgManaged.setAttribute('data-apogee-glass-role', 'badge');

      const svgBg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svgBg.setAttribute('class', 'bg-background');

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: agentResp,
            addedNodes: [svgManaged],
          })
        )
      ).toBe(false);

      expect(
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: agentResp,
            removedNodes: [svgBg],
          })
        )
      ).toBe(false);
    });
  });

  // ==========================================================================
  // 4. attributes outside STREAMING_TEXT_SEL & childList outside agent-response
  // ==========================================================================

  describe('4. attributes outside STREAMING_TEXT_SEL and childList outside [data-testid="agent-response"] MUST return false', () => {
    it('strictly returns false for attributes mutations outside STREAMING_TEXT_SEL even inside [data-testid="agent-response"]', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');

      const statusRow = document.createElement('div');
      statusRow.className = 'tool-status-row';
      const stepPlan = document.createElement('div');
      stepPlan.setAttribute('data-testid', 'step-plan');
      const changedFiles = document.createElement('div');
      changedFiles.setAttribute('data-testid', 'changed-files-card');
      const bgNode = document.createElement('div');
      bgNode.className = 'bg-background';
      const glassHost = document.createElement('div');
      glassHost.setAttribute('data-apogee-gpu-glass-host', '1');

      agentResp.append(statusRow, stepPlan, changedFiles, bgNode, glassHost);
      document.body.appendChild(agentResp);

      for (const [label, target, attr] of [
        ['agent-response itself (class)', agentResp, 'class'],
        ['agent-response itself (style)', agentResp, 'style'],
        ['tool status row inside agent-response (data-state)', statusRow, 'data-state'],
        ['step-plan inside agent-response (class)', stepPlan, 'class'],
        ['changed-files-card inside agent-response (aria-expanded)', changedFiles, 'aria-expanded'],
        ['.bg-background inside agent-response (class)', bgNode, 'class'],
        ['gpu-glass-host inside agent-response (style)', glassHost, 'style'],
      ] as const) {
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'attributes',
              target,
              attributeName: attr,
            })
          ),
          `attributes on ${label}`
        ).toBe(false);
      }
    });

    it('strictly returns false for childList mutations outside [data-testid="agent-response"] (sidebar, titlebar, aux-pane-split, autoscroll-viewport/new user bubble, composer, document.body portals)', () => {
      const sidebar = document.createElement('aside');
      sidebar.setAttribute('data-testid', 'sidebar');
      const titlebar = document.createElement('header');
      titlebar.setAttribute('data-testid', 'titlebar');
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', '');
      auxSplit.appendChild(sidePanelBody);

      const viewport = document.createElement('div');
      viewport.setAttribute('data-testid', 'autoscroll-viewport');
      const composer = document.createElement('div');
      composer.className = 'surface-composer-card';

      document.body.append(sidebar, titlebar, auxSplit, viewport, composer);

      const benignDiv = document.createElement('div');
      benignDiv.textContent = 'benign';
      const benignText = document.createTextNode('hello');
      const newUserBubble = document.createElement('div');
      newUserBubble.setAttribute('data-testid', 'user-message-bubble');
      const portalDiv = document.createElement('div');

      const outsideCases: Array<[string, Node, Node[]]> = [
        ['sidebar benign div', sidebar, [benignDiv]],
        ['titlebar benign text', titlebar, [benignText]],
        ['aux-pane-split benign div', auxSplit, [benignDiv]],
        ['side-panel-body benign div', sidePanelBody, [benignDiv]],
        ['autoscroll-viewport new user bubble', viewport, [newUserBubble]],
        ['autoscroll-viewport benign wrapper', viewport, [benignDiv]],
        ['composer benign span', composer, [document.createElement('span')]],
        ['document.body portal mount', document.body, [portalDiv]],
      ];

      for (const [label, target, added] of outsideCases) {
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target,
              addedNodes: added,
            })
          ),
          `outside childList added: ${label}`
        ).toBe(false);

        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'childList',
              target,
              removedNodes: added,
            })
          ),
          `outside childList removed: ${label}`
        ).toBe(false);
      }

      // Attributes outside agent-response also return false
      for (const el of [sidebar, titlebar, auxSplit, viewport, composer, document.body]) {
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({
              type: 'attributes',
              target: el,
              attributeName: 'class',
            })
          )
        ).toBe(false);
      }
    });
  });

  // ==========================================================================
  // 5. Defensive resilience: null, undefined, detached, Text/Comment, empty lists
  // ==========================================================================

  describe('5. Defensive resilience against null, undefined, detached nodes, Text/Comment targets, and empty/malformed NodeLists', () => {
    it('survives null, undefined, detached elements/text/comments, DocumentFragment, and empty addedNodes/removedNodes without throwing', () => {
      const detachedDiv = document.createElement('div');
      const detachedText = document.createTextNode('orphan');
      const detachedComment = document.createComment('orphan-comment');
      const frag = document.createDocumentFragment();
      frag.appendChild(document.createElement('span'));

      // Detached streaming container with nested text still identifies cleanly without throwing
      const detachedCode = document.createElement('code');
      const detachedCodeText = document.createTextNode('const x = 1;');
      detachedCode.appendChild(detachedCodeText);

      expect(() => host.isStreamingTextMutationTarget(null)).not.toThrow();
      expect(host.isStreamingTextMutationTarget(null)).toBe(false);

      expect(() =>
        host.isStreamingTextMutationTarget(undefined as unknown as Node | null)
      ).not.toThrow();
      expect(host.isStreamingTextMutationTarget(undefined as unknown as Node | null)).toBe(false);

      expect(host.isStreamingTextMutationTarget(detachedDiv)).toBe(false);
      expect(host.isStreamingTextMutationTarget(detachedText)).toBe(false);
      expect(host.isStreamingTextMutationTarget(detachedComment)).toBe(false);
      expect(host.isStreamingTextMutationTarget(frag)).toBe(false);
      expect(host.isStreamingTextMutationTarget(detachedCode)).toBe(true);
      expect(host.isStreamingTextMutationTarget(detachedCodeText)).toBe(true);

      // isIgnorableStreamingMutationRecord with null/undefined records
      expect(() =>
        host.isIgnorableStreamingMutationRecord(null as unknown as MutationRecord)
      ).not.toThrow();
      expect(host.isIgnorableStreamingMutationRecord(null as unknown as MutationRecord)).toBe(
        false
      );

      expect(() =>
        host.isIgnorableStreamingMutationRecord(undefined as unknown as MutationRecord)
      ).not.toThrow();
      expect(host.isIgnorableStreamingMutationRecord(undefined as unknown as MutationRecord)).toBe(
        false
      );

      const edgeRecords: MutationRecord[] = [
        makeMutationRecord({ type: 'childList', target: null }),
        makeMutationRecord({ type: 'childList', target: undefined }),
        makeMutationRecord({ type: 'attributes', target: null, attributeName: 'class' }),
        makeMutationRecord({ type: 'characterData', target: null }),
        makeMutationRecord({ type: 'childList', target: detachedDiv }),
        makeMutationRecord({ type: 'childList', target: detachedText }),
        makeMutationRecord({ type: 'childList', target: detachedComment }),
        makeMutationRecord({ type: 'attributes', target: detachedText, attributeName: 'class' }),
        makeMutationRecord({ type: 'characterData', target: detachedText }),
        makeMutationRecord({ type: 'characterData', target: detachedComment }),
      ];

      for (const rec of edgeRecords) {
        expect(() => host.isIgnorableStreamingMutationRecord(rec)).not.toThrow();
        expect(host.isIgnorableStreamingMutationRecord(rec)).toBe(false);
      }

      // Detached [data-testid="agent-response"] with Text/Comment targets & empty NodeLists
      const detachedAgentResp = document.createElement('div');
      detachedAgentResp.setAttribute('data-testid', 'agent-response');
      const detachedRespText = document.createTextNode('hi');
      const detachedRespComment = document.createComment('c');
      detachedAgentResp.append(detachedRespText, detachedRespComment);

      expect(() =>
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: detachedAgentResp,
            addedNodes: [],
            removedNodes: [],
          })
        )
      ).not.toThrow();

      expect(() =>
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: detachedRespText,
            addedNodes: [],
            removedNodes: [],
          })
        )
      ).not.toThrow();

      expect(() =>
        host.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: detachedRespComment,
            addedNodes: [],
            removedNodes: [],
          })
        )
      ).not.toThrow();
    });

    it('survives malformed MutationRecords with undefined addedNodes/removedNodes inside [data-testid="agent-response"] without throwing', () => {
      const agentResp = document.createElement('div');
      agentResp.setAttribute('data-testid', 'agent-response');
      document.body.appendChild(agentResp);

      expect(() =>
        host.isIgnorableStreamingMutationRecord({
          type: 'childList',
          target: agentResp,
          addedNodes: undefined as unknown as NodeList,
          removedNodes: undefined as unknown as NodeList,
          previousSibling: null,
          nextSibling: null,
          attributeName: null,
          attributeNamespace: null,
          oldValue: null,
        })
      ).not.toThrow();
    });
  });
});
