/**
 * Meeting Chief Lite - Core Types
 */

export interface Meeting {
  id: string;
  otter_id: string | null;
  title: string;
  transcript: string | null;
  summary: string | null;
  start_time: string | null;
  end_time: string | null;
  duration_seconds: number | null;
  participants: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface TranscriptChunk {
  id: string;
  meeting_id: string;
  chunk_index: number;
  speaker: string | null;
  content: string;
  start_time: number | null;
  end_time: number | null;
  created_at: string;
}

export interface TranscriptVector {
  id: string;
  chunk_id: string;
  embedding: Buffer;
  model: string;
  dimensions: number;
  created_at: string;
}

export interface EmbeddingJob {
  id: string;
  meeting_id: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  error: string | null;
  retry_count: number;
  created_at: string;
  completed_at: string | null;
}

export interface SyncRun {
  id: string;
  source: string;
  status: 'running' | 'completed' | 'failed';
  items_synced: number;
  error: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface Speaker {
  id: string;
  name: string;
  email: string | null;
  aliases: string[] | null;
  first_seen: string | null;
  last_seen: string | null;
  meeting_count: number;
}

export interface SearchResult {
  meeting_id: string;
  meeting_title: string;
  date: string | null;
  chunk: string;
  speaker: string | null;
  relevance: number;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  total: number;
}

export interface MeetingStats {
  total_meetings: number;
  total_chunks: number;
  total_vectors: number;
  oldest_meeting: string | null;
  newest_meeting: string | null;
}
