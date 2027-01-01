import { NextResponse } from 'next/server';
import { requireStaffApi, type Staff } from '@/lib/staffAuth';

/** Staff who may use the Messaging logs API, or the refusal to return. */
export const messageLogsStaff = (): Promise<Staff | NextResponse> => requireStaffApi('messages.view');
