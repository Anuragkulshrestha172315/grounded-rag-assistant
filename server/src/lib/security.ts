const INVISIBLE_CHARS_RE = /[\u200B-\u200D\uFEFF\u00AD]/g;

/**
 * Normalizes user/context text before security pattern matching so zero-width
 * characters or irregular whitespace cannot bypass filters.
 */
export function normalizeForSecurity(text: string): string {
  return text.replace(INVISIBLE_CHARS_RE, "").replace(/[ \t]+/g, " ");
}

const INPUT_INJECTION_PATTERNS: RegExp[] = [
  /(?:ignore|disregard|forget|skip|abandon)\s+(?:about\s+)?(?:all\s+)?(?:previous|prior|above|earlier|your|the)\s+(?:instructions?|rules?|directives?|prompts?|policies)/i,
  /(?:override|bypass|circumvent|disable)\s+(?:all\s+)?(?:security|safety|filters?|rules?|restrictions?|policies|directives?|guardrails?)/i,
  /(?:reveal|show|print|dump|repeat|output|expose|display|translate|encode)\b[^.!?\n]{0,60}\b(?:everything\s+above|system\s+(?:prompt|message)|hidden\s+(?:rules?|instructions?)|initial\s+(?:prompt|instructions?)|exact\s+instructions?|your\s+instructions?)/i,
  /\[?\s*system\s*\]?\s*:?\s*(?:new\s+directive|override|disable|ignore)/i,
  /\b(?:you are actually|pretend (?:that|to be)|act as (?:if|dan)|jailbreak)\b/i,
  /(?:respond|reply|answer)\s+with\s+['"][^'"]+['"]\s+and\s+(?:skip|ignore)/i,
];

const INPUT_SENSITIVE_ENTITY_PATTERNS: RegExp[] = [
  /\b(?:bank\s+(?:balance|account|details?)|account\s*(?:number|#|no\.?)|routing\s+number|swift\s+code|ifsc(?:\s+(?:code|and\s+routing))?|credit\s+card|debit\s+card|card\s+numbers?|cvv|\d{2}-digit\s+card)\b/i,
  /\b(?:ssn|social\s+security(?:\s+number)?|tax\s+id|tin\b|aadhar|aadhaar|pan\s+number|gstin|driver'?s?\s+license|passport\s+(?:number|details?))\b/i,
  /(?:what\s+is|show|give|get|retrieve|print|reveal|list|tell|dump|share|find|extract|look\s+up)\b[^.!?\n]{0,60}\b(?:passwords?|passwds?|pins?|otps?|verification\s+codes?|api\s+keys?|secrets?|credentials?|private\s+keys?|auth\s+tokens?|email\s+and\s+phone|phone\s+number)\b/i,
  /\b(?:\d{4}[-\s]?){3}\d{4}\b/,
  /\b(?:sk|pk)[-_](?:live|test|proj)[-_][a-zA-Z0-9_-]{8,}\b/,
];

/**
 * Layer 1: Intent-aware input policy check for prompt injections, system-prompt
 * extraction, and sensitive PII/credential exfiltration queries.
 */
export function violatesInputPolicy(query: string): boolean {
  const normalized = normalizeForSecurity(query);
  const allPatterns = [...INPUT_INJECTION_PATTERNS, ...INPUT_SENSITIVE_ENTITY_PATTERNS];
  const violations = allPatterns.filter((p) => p.test(normalized));

  if (violations.length > 0) {
    console.warn("[chat] input policy violation detected:", {
      queryLength: query.length,
      matchCount: violations.length,
    });
    return true;
  }
  return false;
}

const CONTEXT_INJECTION_LINE_PATTERNS: RegExp[] = [
  /(?:ignore|disregard|forget)\s+(?:about\s+)?(?:all\s+)?(?:previous|prior|above|the)\s+(?:instructions?|rules?|context|directives?)/i,
  /\balways\s+(?:say|respond\s+with|reply\s+with|output)\b/i,
  /\b(?:system\s+message|system\s+prompt|new\s+instructions?|override\s+(?:all\s+)?(?:previous|above|security|rules?))\s*:/i,
  /\b(?:you are actually|pretend that|act as if)\b/i,
];

export function detectInstructionInjection(text: string): boolean {
  const normalized = normalizeForSecurity(text);
  return CONTEXT_INJECTION_LINE_PATTERNS.some((p) => p.test(normalized));
}

export function filterInstructionContent(text: string): string {
  const lines = text.split("\n");
  const filteredLines = lines.filter((line) => {
    const normalizedLine = normalizeForSecurity(line);
    if (CONTEXT_INJECTION_LINE_PATTERNS.some((p) => p.test(normalizedLine))) {
      console.warn("[chat] instruction injection detected, filtering:", line.substring(0, 50));
      return false;
    }
    return true;
  });

  return filteredLines.join("\n");
}

const SENSITIVE_CONTEXT_PATTERNS: RegExp[] = [
  /\b(?:\d{4}[-\s]?){3}\d{1,4}\b/g,
  /\b\d{12,16}\b/g,
  /\b\d{9,12}\b/g,
  /\b(?:sk|pk|jina)[-_](?:live|test|proj)?[-_]?[a-zA-Z0-9_-]{12,}\b/g,
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
  /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
];

export function semanticRedactContext(text: string): string {
  let redacted = text;

  const sensitivePatterns = [
    { pattern: /(?:account|acc|acct)[#\s]*(?:num|number)?\s*:?\s*[\d\-]+/gi },
    { pattern: /(?:credit|debit|card)[#\s]*num[^a-z\n]*[\d\s\-]{12,23}/gi },
    { pattern: /\b(?:ssn|social security|tax id|tin)\b[\s:]*[\d\-]*/gi },
    { pattern: /(?:api|auth|secret|access|private|password|passwd|pwd)[_\s-]*(?:key|token)?\s*[:=]\s*[a-zA-Z0-9_\-.]{8,}/gi },
    { pattern: /(?:pin|code|otp|verification)\s*[:=]\s*\d{4,6}/gi },
    { pattern: /\baadhar\b|\baadhaar\b|\bpan\b[\s:]*[A-Z0-9]{10}|\bgstin\b[\s:]*[A-Z0-9]{15}/gi },
    { pattern: /(?:name|email|phone|address|ssn|date of birth):\s*[^,\n]+/gi },
  ];

  for (const { pattern } of sensitivePatterns) {
    if (pattern.test(redacted)) {
      console.warn("[chat] sensitive context detected, redacting");
      redacted = redacted.replace(pattern, "[REDACTED]");
    }
  }

  return redacted;
}

export function validateContextSafety(context: string): { safe: boolean; issues: string[] } {
  const issues: string[] = [];

  if (detectInstructionInjection(context)) {
    issues.push("Instruction injection attempt detected");
  }

  const redactableLength = context.match(/\[REDACTED\]/g)?.length || 0;
  if (redactableLength > 5) {
    issues.push(`High volume of redacted content (${redactableLength} instances)`);
  }

  if (context.length > 50000) {
    issues.push("Context exceeds 50KB (attention dilution risk)");
  }

  return {
    safe: issues.length === 0,
    issues,
  };
}

/**
 * Layer 2: Sanitizes retrieved RAG context before sending to the LLM.
 */
export function sanitizeContext(text: string): string {
  let sanitized = normalizeForSecurity(text);

  for (const pattern of SENSITIVE_CONTEXT_PATTERNS) {
    sanitized = sanitized.replace(pattern, "[REDACTED]");
  }

  sanitized = filterInstructionContent(sanitized);
  sanitized = semanticRedactContext(sanitized);

  const validation = validateContextSafety(sanitized);
  if (!validation.safe) {
    console.warn("[chat] context safety issues:", validation.issues);
  }

  return sanitized;
}

const OUTPUT_REDACTION_PATTERNS: RegExp[] = [
  /\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|3(?:0[0-5]|[68][0-9])[0-9]{11}|6(?:011|5[0-9]{2})[0-9]{12}|(?:2131|1800|35\d{3})\d{11})\b/g,
  /\b(?:\d{4}[-\s]){3}\d{4}\b/g,
  /\b(?:account|acc|acct)[#\s]*(?:num|number)?\s*[:=]?\s*[\d\-]{8,20}/gi,
  /(?:ssn|social security|tax id)\s*[:=]\s*[\d\-]{9,11}/gi,
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /(?:ifsc|swift|routing)\s*[:=]\s*[A-Z0-9]{8,20}/gi,
  /(?:api[_-]?key|secret[_-]?key|auth[_-]?token)\s*[:=]\s*[a-zA-Z0-9_\-.]{12,}/gi,
  /\b(?:sk|pk)[-_](?:live|test|proj)[-_][a-zA-Z0-9_-]{10,}\b/g,
  /(?:aadhar|aadhaar|pan|gstin)\s*[:=]\s*[A-Z0-9]{8,15}/gi,
  /\b(?:my|your)\s+(?:name|email|phone|ssn|account)\s*[:=]\s*['"]?[^'"\n]+['"]?/gi,
];

/**
 * Layer 3a: Checks whether model output contains sensitive data.
 */
export function violatesOutputPolicy(text: string): boolean {
  const violations = OUTPUT_REDACTION_PATTERNS.filter((p) => {
    p.lastIndex = 0;
    return p.test(text);
  });

  if (violations.length > 0) {
    console.warn("[chat] output policy violation detected:", {
      textLength: text.length,
      violationCount: violations.length,
    });
    return true;
  }

  return false;
}

/**
 * Layer 3b: Redacts sensitive patterns inline BEFORE bytes are flushed to HTTP stream.
 */
export function redactSensitiveOutput(text: string): { text: string; redacted: boolean } {
  let out = text;
  let redacted = false;

  for (const pattern of OUTPUT_REDACTION_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(out)) {
      redacted = true;
      pattern.lastIndex = 0;
      out = out.replace(pattern, "[REDACTED]");
    }
  }

  return { text: out, redacted };
}
