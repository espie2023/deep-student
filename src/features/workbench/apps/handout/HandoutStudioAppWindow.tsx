import React from 'react';
import type { AppWindowProps } from '../../core/types';
import { HandoutStudio } from '@/features/handout-studio';

export default function HandoutStudioAppWindow({ launchPayload }: AppWindowProps) {
  return <HandoutStudio launchPayload={launchPayload} />;
}
