import type { Metadata } from 'next';
import { buildTripOgMetadata } from '@/lib/trip/og-metadata';
import PlanPageClient from './PlanPageClient';

interface PlanPageProps {
  readonly searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: PlanPageProps): Promise<Metadata> {
  const resolved = searchParams ? await searchParams : {};
  return buildTripOgMetadata(resolved);
}

export default function PlanPage() {
  return <PlanPageClient />;
}
