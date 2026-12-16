/**
 * A question an MCP tool asks the person during its call (MCP "elicitation"): the shapes the
 * server hands to the browser and takes back.
 */

/** One form field: the flat JSON Schema subset MCP elicitation allows. */
export interface MCPQuestionField {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  title?: string;
  description?: string;
  default?: string | number | boolean | string[];
  format?: string;
  enum?: string[];
  enumNames?: string[];
  oneOf?: MCPQuestionChoice[];
  items?: { enum?: string[]; enumNames?: string[]; anyOf?: MCPQuestionChoice[] };
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

export interface MCPQuestionChoice {
  const: string;
  title: string;
}

export interface MCPQuestionForm {
  mode: 'form';
  message: string;
  requestedSchema: {
    type: 'object';
    properties: Record<string, MCPQuestionField>;
    required?: string[];
  };
}

export interface MCPQuestionLink {
  mode: 'url';
  message: string;
  url: string;
}

export type MCPQuestionRequest = MCPQuestionForm | MCPQuestionLink;

/** One open ask. A tool may ask several things at once, each under its own key. */
export interface MCPQuestion {
  id: string;
  conversationId: string;
  /** The tool that asks, as a person can read it. */
  toolName: string;
  /** Milliseconds left to answer when the server sent this. Relative: the two clocks may differ. */
  expiresIn: number;
  requests: Record<string, MCPQuestionRequest>;
}

export type MCPQuestionValue = string | number | boolean | string[];

/** `content` is present on `accept` of a form only. */
export interface MCPQuestionResponse {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, MCPQuestionValue>;
}

export interface MCPQuestionAnswer {
  id: string;
  conversationId: string;
  responses: Record<string, MCPQuestionResponse>;
}
