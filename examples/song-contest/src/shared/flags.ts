import type { Country } from './contest.ts';
// The flags, from flag-icons (MIT). The build emits each one, or inlines a
// small one, and resolves its URL relative to the module at run time.
import al from 'flag-icons/flags/4x3/al.svg?url';
import am from 'flag-icons/flags/4x3/am.svg?url';
import at from 'flag-icons/flags/4x3/at.svg?url';
import au from 'flag-icons/flags/4x3/au.svg?url';
import az from 'flag-icons/flags/4x3/az.svg?url';
import be from 'flag-icons/flags/4x3/be.svg?url';
import ch from 'flag-icons/flags/4x3/ch.svg?url';
import cy from 'flag-icons/flags/4x3/cy.svg?url';
import cz from 'flag-icons/flags/4x3/cz.svg?url';
import de from 'flag-icons/flags/4x3/de.svg?url';
import dk from 'flag-icons/flags/4x3/dk.svg?url';
import ee from 'flag-icons/flags/4x3/ee.svg?url';
import es from 'flag-icons/flags/4x3/es.svg?url';
import fi from 'flag-icons/flags/4x3/fi.svg?url';
import fr from 'flag-icons/flags/4x3/fr.svg?url';
import gb from 'flag-icons/flags/4x3/gb.svg?url';
import ge from 'flag-icons/flags/4x3/ge.svg?url';
import gr from 'flag-icons/flags/4x3/gr.svg?url';
import hr from 'flag-icons/flags/4x3/hr.svg?url';
import ie from 'flag-icons/flags/4x3/ie.svg?url';
import is_ from 'flag-icons/flags/4x3/is.svg?url';
import it from 'flag-icons/flags/4x3/it.svg?url';
import lt from 'flag-icons/flags/4x3/lt.svg?url';
import lu from 'flag-icons/flags/4x3/lu.svg?url';
import lv from 'flag-icons/flags/4x3/lv.svg?url';
import md from 'flag-icons/flags/4x3/md.svg?url';
import me from 'flag-icons/flags/4x3/me.svg?url';
import mt from 'flag-icons/flags/4x3/mt.svg?url';
import nl from 'flag-icons/flags/4x3/nl.svg?url';
import no from 'flag-icons/flags/4x3/no.svg?url';
import pl from 'flag-icons/flags/4x3/pl.svg?url';
import pt from 'flag-icons/flags/4x3/pt.svg?url';
import rs from 'flag-icons/flags/4x3/rs.svg?url';
import se from 'flag-icons/flags/4x3/se.svg?url';
import si from 'flag-icons/flags/4x3/si.svg?url';
import sm from 'flag-icons/flags/4x3/sm.svg?url';
import ua from 'flag-icons/flags/4x3/ua.svg?url';

/** A country's flag, 4:3, to fill its box with `object-fit: cover`. */
export const flags: Record<Country, string> = {
  no,
  es,
  ee,
  it,
  pt,
  ua,
  is: is_,
  gr,
  ie,
  nl,
  lt,
  fr,
  am,
  se,
  hr,
  au,
  de,
  fi,
  pl,
  ch,
  lv,
  be,
  dk,
  at,
  gb,
  si,
  cz,
  cy,
  mt,
  rs,
  al,
  md,
  ge,
  az,
  lu,
  sm,
  me,
};
