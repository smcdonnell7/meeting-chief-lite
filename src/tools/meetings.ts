/**
 * Meeting Chief Lite - Meetings Tool
 * List, get, and browse meeting transcripts
 */

import { z } from 'zod';
import { 
  listMeetings, 
  getMeeting, 
  getRecentMeetings, 
  getChunks,
  getStats 
} from '../lib/database.js';

export const meetingsToolSchema = z.object({
  operation: z.enum(['list', 'get', 'recent', 'stats']).describe(
    'Operation to perform: list (browse meetings), get (retrieve specific meeting), recent (last N days), stats (database statistics)'
  ),
  id: z.string().optional().describe('Meeting ID (required for "get" operation)'),
  limit: z.number().optional().default(20).describe('Maximum results to return'),
  offset: z.number().optional().default(0).describe('Pagination offset'),
  days: z.number().optional().default(7).describe('Number of days for "recent" operation'),
});

export type MeetingsToolInput = z.infer<typeof meetingsToolSchema>;

export async function meetingsTool(input: MeetingsToolInput): Promise<string> {
  const { operation, id, limit, offset, days } = input;

  switch (operation) {
    case 'list': {
      const meetings = listMeetings(limit, offset);
      
      if (meetings.length === 0) {
        return JSON.stringify({
          message: 'No meetings found. Run sync to download meetings from Otter.ai.',
          meetings: [],
          total: 0,
        });
      }

      return JSON.stringify({
        meetings: meetings.map(m => ({
          id: m.id,
          title: m.title,
          date: m.start_time?.slice(0, 10),
          duration_minutes: m.duration_seconds ? Math.round(m.duration_seconds / 60) : null,
          participants: m.participants,
          has_transcript: !!m.transcript,
        })),
        total: meetings.length,
        offset,
        limit,
      });
    }

    case 'get': {
      if (!id) {
        return JSON.stringify({ error: 'Meeting ID required for "get" operation' });
      }

      const meeting = getMeeting(id);
      if (!meeting) {
        return JSON.stringify({ error: `Meeting not found: ${id}` });
      }

      const chunks = getChunks(id);

      return JSON.stringify({
        id: meeting.id,
        title: meeting.title,
        date: meeting.start_time,
        duration_minutes: meeting.duration_seconds ? Math.round(meeting.duration_seconds / 60) : null,
        participants: meeting.participants,
        summary: meeting.summary,
        transcript: meeting.transcript,
        chunk_count: chunks.length,
      });
    }

    case 'recent': {
      const meetings = getRecentMeetings(days);

      if (meetings.length === 0) {
        return JSON.stringify({
          message: `No meetings in the last ${days} days.`,
          meetings: [],
          days,
        });
      }

      return JSON.stringify({
        meetings: meetings.map(m => ({
          id: m.id,
          title: m.title,
          date: m.start_time?.slice(0, 10),
          duration_minutes: m.duration_seconds ? Math.round(m.duration_seconds / 60) : null,
          participants: m.participants,
        })),
        total: meetings.length,
        days,
      });
    }

    case 'stats': {
      const stats = getStats();

      return JSON.stringify({
        total_meetings: stats.total_meetings,
        total_chunks: stats.total_chunks,
        total_vectors: stats.total_vectors,
        coverage: stats.total_chunks > 0 
          ? `${Math.round((stats.total_vectors / stats.total_chunks) * 100)}%`
          : '0%',
        date_range: {
          oldest: stats.oldest_meeting?.slice(0, 10),
          newest: stats.newest_meeting?.slice(0, 10),
        },
      });
    }

    default:
      return JSON.stringify({ error: `Unknown operation: ${operation}` });
  }
}

export const meetingsToolDefinition = {
  name: 'meetings',
  description: 'Browse and retrieve meeting transcripts from Otter.ai. Operations: list (browse all), get (specific meeting), recent (last N days), stats (database info).',
  inputSchema: {
    type: 'object' as const,
    properties: {
      operation: {
        type: 'string',
        enum: ['list', 'get', 'recent', 'stats'],
        description: 'Operation to perform',
      },
      id: {
        type: 'string',
        description: 'Meeting ID (required for "get" operation)',
      },
      limit: {
        type: 'number',
        description: 'Maximum results to return (default: 20)',
      },
      offset: {
        type: 'number',
        description: 'Pagination offset (default: 0)',
      },
      days: {
        type: 'number',
        description: 'Number of days for "recent" operation (default: 7)',
      },
    },
    required: ['operation'],
  },
};
