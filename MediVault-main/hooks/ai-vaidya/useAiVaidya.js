// AI-Vaidya — useAiVaidya.js | MediVault Platform

import { useState, useCallback, useRef } from 'react';
import apiClient, { errorMessage } from '../../utils/api';

// The API (POST /api/v1/ai/query) signs the user in, checks their AI tier and, for a patient's
// context, consent; then it asks the AI service. Same session cookie + CSRF as every API call.
async function postAiVaidyaQuery(payload) {
  const res = await apiClient.post('/v1/ai/query', payload, { timeout: 30_000 });
  return res.data.data;
}

const MAX_HISTORY_TURNS = 10;

function makeId() {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Main chat hook. Manages message state and API communication.
 *
 * portalContext — object from usePortalContext()
 */
export function useAiVaidya(portalContext) {
  const [messages, setMessages]                   = useState([]);
  const [isLoading, setIsLoading]                 = useState(false);
  const [error, setError]                         = useState(null);
  const [conversationHistory, setConvHistory]     = useState([]);

  // Track the last user query for retry
  const lastQueryRef = useRef({ query: null, file: null });

  // ── Add a message to the list ──────────────────────────────────────────────
  const addMessage = useCallback((role, content, extras = {}) => {
    const msg = {
      id:        makeId(),
      role,
      content,
      timestamp: new Date(),
      sources:   extras.sources    || null,
      disclaimer:extras.disclaimer || null,
      urgency:   extras.urgency    || 'normal',
    };
    setMessages(prev => [...prev, msg]);
    return msg;
  }, []);

  // ── Core send logic ────────────────────────────────────────────────────────
  const _doSend = useCallback(async (query, uploadedFile) => {
    if (!query?.trim() && !uploadedFile) return;
    setError(null);

    // 1. Add user message immediately
    addMessage('user', query || '📎 Document attached');

    // 2. Trim conversation history to last MAX_HISTORY_TURNS turns
    const historyToSend = conversationHistory.slice(-MAX_HISTORY_TURNS);

    // 3. Show loading bubble
    const loadingId = makeId();
    setMessages(prev => [...prev, { id: loadingId, role: 'loading' }]);
    setIsLoading(true);

    try {
      // 4. POST to the AI-Vaidya API endpoint
      const payload = {
        query:               query || '',
        conversationHistory: historyToSend,
        // A clinician's question about a patient; a patient's own context comes from the session.
        ...(portalContext?.portalId !== 'patient' && portalContext?.patientId
          ? { patientId: String(portalContext.patientId) }
          : {}),
      };

      if (uploadedFile) {
        payload.file = {
          data:     uploadedFile.base64,
          mimeType: uploadedFile.mimeType,
          name:     uploadedFile.name,
        };
      }

      const data = await postAiVaidyaQuery(payload);

      // 5. Remove loading bubble, add AI response
      setMessages(prev => {
        const filtered = prev.filter(m => m.id !== loadingId);
        return [
          ...filtered,
          {
            id:         makeId(),
            role:       'assistant',
            content:    data.response || 'Sorry, I could not generate a response.',
            timestamp:  new Date(),
            sources:    data.sources    || null,
            // The disclaimer is already part of the answer text (joined by the server).
            disclaimer: null,
            urgency:    data.urgency    || 'normal',
          },
        ];
      });

      // 6. Update conversation history — keep at most MAX_HISTORY_TURNS * 2 entries
      //    so the state never grows unbounded across a long chat session.
      setConvHistory(prev => {
        const updated = [
          ...prev,
          { role: 'user',      content: query || '' },
          { role: 'assistant', content: data.response || '' },
        ];
        return updated.slice(-(MAX_HISTORY_TURNS * 2));
      });

    } catch (err) {
      // Remove loading bubble, show error message
      setMessages(prev => {
        const filtered = prev.filter(m => m.id !== loadingId);
        const isRateLimit = err?.response?.status === 429;
        const is403       = err?.response?.status === 403;
        const errText = isRateLimit
          ? 'Too many requests. Please wait a moment before sending another message.'
          : is403
          ? (errorMessage(err) || 'Access denied for this type of query.')
          : 'I\'m having a little trouble right now. Please try again in a moment, or contact your doctor directly for urgent queries.';

        return [
          ...filtered,
          {
            id:         makeId(),
            role:       'assistant',
            content:    errText,
            timestamp:  new Date(),
            sources:    null,
            disclaimer: null,
            urgency:    'normal',
          },
        ];
      });
      setError(err?.message || 'Unknown error');
    } finally {
      setIsLoading(false);
    }
  }, [addMessage, conversationHistory, portalContext]);

  // ── Public: sendMessage ────────────────────────────────────────────────────
  const sendMessage = useCallback((query, uploadedFile = null) => {
    lastQueryRef.current = { query, file: uploadedFile };
    return _doSend(query, uploadedFile);
  }, [_doSend]);

  // ── Public: retryLastMessage ───────────────────────────────────────────────
  const retryLastMessage = useCallback(() => {
    const { query, file } = lastQueryRef.current;
    if (query || file) {
      return _doSend(query, file);
    }
  }, [_doSend]);

  // ── Public: clearConversation ──────────────────────────────────────────────
  const clearConversation = useCallback(() => {
    setMessages([]);
    setConvHistory([]);
    setError(null);
    lastQueryRef.current = { query: null, file: null };
  }, []);

  return {
    messages,
    isLoading,
    error,
    sendMessage,
    clearConversation,
    retryLastMessage,
    hasMessages: messages.filter(m => m.role !== 'loading').length > 0,
  };
}
