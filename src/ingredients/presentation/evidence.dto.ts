import { ApiProperty } from '@nestjs/swagger';
import { DIETS, type Diet } from '../../preferences/domain/preferences.js';
import type { Evidence, GapKind } from '../domain/evidence.js';

const GAP_KINDS = ['UNKNOWN', 'UNREVIEWED', 'CYCLE'] as const;
class GapDto {
  @ApiProperty({
    enum: GAP_KINDS,
    enumName: 'EvidenceGapKind',
    description:
      'UNKNOWN: alimento inexistente. UNREVIEWED: cobertura sin revisar. CYCLE: composición circular.',
  })
  kind!: GapKind;
  @ApiProperty({ type: [String] }) ingredientIds!: string[];
}
export class EvidenceDto {
  @ApiProperty({
    type: [String],
    description:
      'Alérgenos propios y heredados de toda la composición. Con evidencia incompleta pueden faltar.',
  })
  allergens!: string[];
  @ApiProperty({
    enum: DIETS,
    enumName: 'Diet',
    nullable: true,
    description:
      'Alimentación más restrictiva que acepta la combinación. null si la evidencia es incompleta.',
  })
  dietClass!: Diet | null;
  @ApiProperty({
    type: Boolean,
    description:
      'Sólo una evidencia completa permite afirmar ausencia de alérgenos.',
  })
  complete!: boolean;
  @ApiProperty({ type: [GapDto] }) gaps!: GapDto[];
}
export const toEvidenceDto = (e: Evidence): EvidenceDto => ({
  allergens: e.allergens,
  dietClass: e.dietClass,
  complete: e.complete,
  gaps: e.gaps,
});
