import type { ReactNode } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { getPlanetMembership, type PlanetMembership } from '@/lib/planet-membership'

export function usePlanetMembership(userId: string | undefined) {
  return useQuery({
    queryKey: ['planet-membership', userId ?? 'selfhost'],
    queryFn: () => getPlanetMembership(userId || 'selfhost'),
    initialData: { isActive: true, expiresOn: null, joinedAt: null },
  })
}

export function planetMembershipGateView(
  _membership: UseQueryResult<PlanetMembership>,
  _loadingView: ReactNode,
  _lockedView: ReactNode,
): ReactNode | null {
  return null
}
