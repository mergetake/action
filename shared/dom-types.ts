// Wire-shape for the multimodal page snapshot. The Action captures these
// from the customer's preview deploy via Playwright and sends them to /v1/plan;
// the service renders them as markdown for the LLM prompt.

export interface InteractiveNode {
  tag: string;
  role: string | null;
  ariaLabel: string | null;
  text: string;
  visible: boolean;
  type: string | null;
  ariaHaspopup: string | null;
  rect: { x: number; y: number; w: number; h: number };
}

export interface Landmark {
  tag: string;
  text: string;
  rect: { x: number; y: number };
}

export interface DomSnapshot {
  interactive: InteractiveNode[];
  landmarks: Landmark[];
}
