export interface ConversationList {
  activeId: string;
  entries: { id: string; title: string; createdAt?: number }[];
  canCreate: boolean;
}

export interface ConversationRequest {
  action: "create" | "select";
  id?: string;
}

export interface ConversationMessage {
  key: string;
  role: "user" | "assistant";
  text: string;
  tool_display?: { text: string; placeholders: Record<string, string> };
}

export interface ConversationResponse {
  conversations: ConversationList | null;
  messages?: ConversationMessage[];
  error?: string;
}
