/**
 * Meeting Chief Lite - Otter.ai Sync
 * Simplified sync client for downloading meeting transcripts
 */

import { 
  upsertMeeting, 
  insertChunks, 
  startSyncRun, 
  completeSyncRun,
  createEmbeddingJob,
  getDb
} from './database.js';

const OTTER_API_BASE = 'https://otter.ai/forward/api/v1';
const MAX_RETRIES = 5;
const BASE_RETRY_DELAY = 1000;
const RATE_LIMIT_DELAY = 500;
const BATCH_SIZE = 5;
const DEFAULT_SYNC_DAYS = 90;

interface OtterSession {
  cookies: string;
  csrfToken: string;
  userId: string;
}

interface OtterSpeaker {
  id: number;
  speaker_name: string;
  speaker_email?: string | null;
}

interface OtterSpeech {
  otid: string;
  title: string;
  start_time: number;
  end_time: number;
  duration: number;
  summary: string;
  process_finished: boolean;
  speakers: OtterSpeaker[];
}

interface OtterTranscriptSegment {
  transcript: string;
  speaker_id: string | null;
  start_offset: number;
  end_offset: number;
}

interface OtterSpeechDetail extends OtterSpeech {
  transcripts: OtterTranscriptSegment[];
  short_abstract_summary?: string;
  owner?: { name?: string; email?: string };
  calendar_guests?: Array<{ email?: string; name?: string }>;
}

async function fetchWithRetry(
  fetchFn: () => Promise<Response>,
  maxRetries = MAX_RETRIES
): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const response = await fetchFn();

      if (response.status >= 500 && attempt < maxRetries - 1) {
        const delay = BASE_RETRY_DELAY * Math.pow(2, attempt);
        console.error(`Server error ${response.status}, retrying in ${delay}ms`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }

      if (response.status === 429 && attempt < maxRetries - 1) {
        const delay = BASE_RETRY_DELAY * Math.pow(2, attempt + 1);
        console.error(`Rate limited, retrying in ${delay}ms`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }

      return response;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt < maxRetries - 1) {
        const delay = BASE_RETRY_DELAY * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }

  throw lastError || new Error('Max retries exceeded');
}

function getCookieValue(setCookieStr: string, cookieName: string): { value: string; header: string } {
  const match = setCookieStr.match(new RegExp(`${cookieName}=([^;]+)`));
  const value = match ? match[1] : '';
  const headerMatch = setCookieStr.match(/^([^;]+)/);
  const header = headerMatch ? headerMatch[1] : '';
  return { value, header };
}

async function loginToOtter(email: string, password: string): Promise<OtterSession> {
  console.error('[Otter] Logging in...');

  // Get CSRF token
  const csrfResponse = await fetchWithRetry(() =>
    fetch(`${OTTER_API_BASE}/login_csrf`, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
    })
  );

  const csrfSetCookie = csrfResponse.headers.get('set-cookie') || '';
  const { value: csrfToken, header: csrfCookie } = getCookieValue(csrfSetCookie, 'csrftoken');

  if (!csrfToken) {
    throw new Error('Failed to get CSRF token from Otter.ai');
  }

  // Login with Basic auth
  const basicAuth = Buffer.from(`${email}:${password}`).toString('base64');

  const loginResponse = await fetchWithRetry(() =>
    fetch(`${OTTER_API_BASE}/login?username=${encodeURIComponent(email)}`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${basicAuth}`,
        'X-CSRFToken': csrfToken,
        'Cookie': csrfCookie,
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'Accept': 'application/json',
      },
    })
  );

  if (!loginResponse.ok) {
    const errorText = await loginResponse.text();
    throw new Error(`Login failed: ${loginResponse.status} - ${errorText}`);
  }

  const loginData = await loginResponse.json() as {
    status?: string;
    message?: string;
    user?: { userid?: string };
    userid?: string;
  };

  if (loginData.status === 'Error' || loginData.status === 'failed') {
    throw new Error(`Otter login error: ${loginData.message}`);
  }

  const loginSetCookie = loginResponse.headers.get('set-cookie') || '';
  const allCookies: string[] = [csrfCookie];

  const cookieParts = loginSetCookie.split(/,(?=\s*[a-zA-Z])/);
  for (const part of cookieParts) {
    const match = part.match(/^([^;]+)/);
    if (match && !match[1].toLowerCase().startsWith('path') && !match[1].toLowerCase().startsWith('expires')) {
      allCookies.push(match[1].trim());
    }
  }

  console.error('[Otter] Login successful');

  return {
    cookies: allCookies.join('; '),
    csrfToken,
    userId: loginData.user?.userid || loginData.userid || '',
  };
}

async function fetchSpeeches(
  session: OtterSession, 
  existingOtids: Set<string>,
  syncDays: number
): Promise<OtterSpeech[]> {
  const allSpeeches: OtterSpeech[] = [];
  let cursor: number | null = null;
  let hasMore = true;
  let page = 0;
  const minTimestamp = Math.floor((Date.now() - syncDays * 24 * 60 * 60 * 1000) / 1000);

  console.error(`[Otter] Fetching speeches from last ${syncDays} days...`);

  while (hasMore && page < 100) {
    const url = cursor
      ? `${OTTER_API_BASE}/speeches?userid=${session.userId}&page_size=50&last_load_ts=${cursor}&modified_after=1`
      : `${OTTER_API_BASE}/speeches?userid=${session.userId}&page_size=50`;

    const response = await fetchWithRetry(() =>
      fetch(url, {
        headers: {
          'Cookie': session.cookies,
          'X-CSRFToken': session.csrfToken,
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        },
      })
    );

    if (!response.ok) {
      console.error(`[Otter] Failed to fetch speeches page ${page}: ${response.status}`);
      break;
    }

    const data = await response.json() as {
      speeches?: OtterSpeech[];
      end_of_list?: boolean;
      last_load_ts?: number;
    };

    let speeches = data.speeches || [];

    // Filter by date
    speeches = speeches.filter(s => s.start_time >= minTimestamp);

    // Early stop if all speeches already exist
    const newSpeeches = speeches.filter(s => !existingOtids.has(s.otid));
    if (newSpeeches.length === 0 && speeches.length > 0) {
      console.error(`[Otter] Page ${page}: All ${speeches.length} speeches already exist, stopping`);
      break;
    }

    allSpeeches.push(...speeches);

    // Check if we've gone past the date cutoff
    const oldestOnPage = data.speeches?.[data.speeches.length - 1];
    if (oldestOnPage && oldestOnPage.start_time < minTimestamp) {
      console.error(`[Otter] Reached date cutoff at page ${page}`);
      break;
    }

    if (data.end_of_list || speeches.length === 0 || data.last_load_ts === cursor) {
      hasMore = false;
    } else {
      cursor = data.last_load_ts ?? null;
      page++;
      await new Promise(r => setTimeout(r, RATE_LIMIT_DELAY));
    }
  }

  console.error(`[Otter] Found ${allSpeeches.length} speeches`);
  return allSpeeches;
}

async function fetchSpeechDetail(session: OtterSession, otid: string): Promise<OtterSpeechDetail | null> {
  try {
    const response = await fetchWithRetry(() =>
      fetch(`${OTTER_API_BASE}/speech?otid=${otid}&userid=${session.userId}`, {
        headers: {
          'Cookie': session.cookies,
          'X-CSRFToken': session.csrfToken,
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        },
      })
    );

    if (!response.ok) {
      console.error(`[Otter] Failed to fetch speech ${otid}: ${response.status}`);
      return null;
    }

    const data = await response.json() as { speech?: OtterSpeechDetail };
    return data.speech || null;
  } catch (error) {
    console.error(`[Otter] Error fetching speech ${otid}:`, error);
    return null;
  }
}

function buildSpeakerMap(speakers: OtterSpeaker[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (speakers) {
    speakers.forEach(s => map.set(String(s.id), s.speaker_name));
  }
  return map;
}

function formatTimestamp(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

function buildTranscript(speech: OtterSpeechDetail): string {
  if (!speech.transcripts?.length) return '';

  const speakerMap = buildSpeakerMap(speech.speakers);

  return speech.transcripts
    .sort((a, b) => a.start_offset - b.start_offset)
    .map(t => {
      const timestamp = formatTimestamp(t.start_offset);
      const speaker = t.speaker_id !== null
        ? (speakerMap.get(String(t.speaker_id)) || `Speaker ${t.speaker_id}`)
        : 'Unknown';
      return `[${timestamp}] ${speaker}: ${t.transcript}`;
    })
    .join('\n');
}

function parseChunks(speech: OtterSpeechDetail, meetingId: string) {
  if (!speech.transcripts?.length) return [];

  const speakerMap = buildSpeakerMap(speech.speakers);
  const fallbackSpeaker = speech.owner?.name || speech.speakers?.[0]?.speaker_name || 'Unknown';

  return speech.transcripts
    .filter(s => s.transcript?.trim().length > 0)
    .sort((a, b) => a.start_offset - b.start_offset)
    .map((segment, index) => ({
      id: `chunk_${meetingId}_${index}`,
      meeting_id: meetingId,
      chunk_index: index,
      content: segment.transcript,
      speaker: segment.speaker_id !== null
        ? (speakerMap.get(String(segment.speaker_id)) || `Speaker ${segment.speaker_id}`)
        : fallbackSpeaker,
      start_time: segment.start_offset / 1000,
      end_time: segment.end_offset / 1000,
    }));
}

export interface SyncResult {
  success: boolean;
  synced: number;
  failed: number;
  error?: string;
}

export async function runOtterSync(syncDays = DEFAULT_SYNC_DAYS): Promise<SyncResult> {
  const email = process.env.OTTER_EMAIL;
  const password = process.env.OTTER_PASSWORD;

  if (!email || !password) {
    return {
      success: false,
      synced: 0,
      failed: 0,
      error: 'OTTER_EMAIL and OTTER_PASSWORD environment variables required'
    };
  }

  const db = getDb();
  const syncRunId = startSyncRun('otter');
  let syncedCount = 0;
  let failedCount = 0;

  try {
    const session = await loginToOtter(email, password);

    // Get existing otids
    const existing = db.prepare('SELECT otter_id FROM meetings WHERE otter_id IS NOT NULL').all() as { otter_id: string }[];
    const existingOtids = new Set(existing.map(m => m.otter_id));
    console.error(`[Otter] ${existingOtids.size} existing meetings in database`);

    const speeches = await fetchSpeeches(session, existingOtids, syncDays);

    // Filter to only new, finished speeches
    const toProcess = speeches.filter(s => s.process_finished && !existingOtids.has(s.otid));
    console.error(`[Otter] Processing ${toProcess.length} new speeches`);

    // Process in batches
    for (let i = 0; i < toProcess.length; i += BATCH_SIZE) {
      const batch = toProcess.slice(i, i + BATCH_SIZE);
      console.error(`[Otter] Batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(toProcess.length / BATCH_SIZE)}`);

      for (const speech of batch) {
        const detail = await fetchSpeechDetail(session, speech.otid);

        if (!detail) {
          failedCount++;
          continue;
        }

        try {
          const meetingId = `meeting_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
          const transcript = buildTranscript(detail);
          const participants = detail.speakers?.map(s => s.speaker_name) || [];

          // Save meeting
          upsertMeeting({
            id: meetingId,
            otter_id: speech.otid,
            title: speech.title || 'Untitled Meeting',
            transcript,
            summary: detail.summary || detail.short_abstract_summary || null,
            start_time: new Date(speech.start_time * 1000).toISOString(),
            end_time: new Date(speech.end_time * 1000).toISOString(),
            duration_seconds: speech.duration,
            participants,
          });

          // Save chunks
          const chunks = parseChunks(detail, meetingId);
          if (chunks.length > 0) {
            insertChunks(chunks);
          }

          // Create embedding job
          createEmbeddingJob(meetingId);

          syncedCount++;
        } catch (error) {
          console.error(`[Otter] Failed to save ${speech.otid}:`, error);
          failedCount++;
        }

        await new Promise(r => setTimeout(r, RATE_LIMIT_DELAY));
      }
    }

    completeSyncRun(syncRunId, syncedCount);
    console.error(`[Otter] Sync complete: ${syncedCount} synced, ${failedCount} failed`);

    return { success: true, synced: syncedCount, failed: failedCount };

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Otter] Sync error: ${message}`);
    completeSyncRun(syncRunId, syncedCount, message);
    return { success: false, synced: syncedCount, failed: failedCount, error: message };
  }
}
