import { saveMedley, serializeMedley } from './bracket-medleys.mjs';
import { parseBracketLogoUrl, saveBracketLogo } from './bracket-logo-attribution.mjs';
import { CommonsLogoSearchError, searchCommonsLogos } from './commons-logo-search.mjs';
import { submitSiteFeedback, listSiteFeedback, deleteSiteFeedback, updateSiteFeedback } from './site-feedback.mjs';
import { createBracketChatEvents, getBracketChat, getBracketChatUnread, markBracketChatRead, postBracketChatMessage } from './bracket-chat.mjs';
import { loadBracketSongColors, loadBracketSongRoster } from './bracket-song-colors.mjs';
import { searchYouTubeVideos, YouTubeSearchError } from './youtube-search.mjs';
import { searchSpotifyTracks, loadSpotifyAlbumTracks, SpotifySearchError } from './spotify-search.mjs';
import {saveAutomaticEmailSetting,saveVotingReminderSetting,validateVotingReminderHours} from './bracket-email-settings.mjs';
import {sendBracketEmail} from './bracket-email.mjs';
import { processSessionEmails } from './session-emails.mjs';
import { sendInvitationStatusEmails } from './invitation-status-email.mjs';
import { isolateBracketSong } from './bracket-song-ownership.mjs';
import { saveBracketRoles } from './bracket-roles.mjs';
import { getBracketInvitation, respondToInvitation, listBracketInvitations, sendBracketInvitations } from './bracket-invitations.mjs';
import { originAllowed } from './hosting-config.mjs';
import { serveStaticSite } from './static-site.mjs';
import { createAuthRateLimiter, readAuthInput } from './auth-abuse.mjs';
import { authorizeBracketRequest, authorizeBracket } from './bracket-access.mjs';
import { getSongOrderLocks } from './song-order-locks.mjs';
import { requestPasswordReset, completePasswordReset, deliverPasswordReset, passwordEmailConfigured } from './password-reset.mjs';
import {adminPageRequest} from './admin-pages.mjs';
import {saveBracketParticipants} from './bracket-participants.mjs';
import {getSessionPlaylists,saveSessionPlaylists,getSessionPlaylistMatchups,updateBracketSessionPlaylists} from './session-playlists.mjs';
import { readJson } from './request-json.mjs';
import {duplicateBracket} from './duplicate-bracket.mjs';
import {getManagedSessions,saveManagedSessions,applySubmittedSessionSchedule,revertManagedSession} from './session-management.mjs';
import {closeFullyVotedWeeks,finalizeClosedMatchups,openNextUntimedWeeks,priorSessionsReadySql,getAdvanceWeekPlan,advanceWeek} from './session-progression.mjs';
import { saveBracketDraft, saveDraftSessionSettings, restoreBracketDraft, bracketListRecord, saveUndrawnBracketRandomization } from './bracket-drafts.mjs';
import { parseSeedingSize, validateAssignedSeeds, seededOrder } from './bracket-seeding.mjs';
import { saveParticipantEmails } from './participant-emails.mjs';
import { parseFinalePlan, awaitingFinaleSql } from './finale-plan.mjs';
import { shuffled, randomizationModes, randomizeReadyRounds, readyRoundSql } from './round-randomization.mjs';
import { applyBallotPrivacy } from './ballot-privacy.mjs';
import { getBracketAlbums, resolveSongAlbums, saveBracketAlbum, removeBracketAlbum } from './bracket-albums.mjs';
import { canPreserveBracketStructure, hasSeedingChanges, applyLiveBracketEdit } from './live-bracket-edit.mjs';
import { memberMatchupView } from './member-bracket-view.mjs';
import { loadAdminBallots, saveAdminBallots, getBallotEditingRound, roundAllowsBallotEditing, correctedWinner, correctedTieMethod } from './admin-ballots.mjs';
import { setBracketPaused, getResumeSchedule, resumeWithSchedule } from './bracket-pause.mjs';
import { tiebreakerOptions, validateSeedTiebreaker, matchupTieExplanation, matchupTieOverride, matchupTieOverrideExplanation } from './tiebreaker.mjs';
import { saveBracketSongs } from './bracket-song-save.mjs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { assignSongSeeds } from './song-seeds.mjs';
import { parseVoteInput } from './vote-input.mjs';
import { verifyPassword } from './passwords.mjs';

// The caller owns the pool and listener. Importing this module opens no connections or timers.
export function createApiServer({ pool, authRateLimiter = createAuthRateLimiter(), hosting = {}, sendInvitations = sendBracketInvitations, sendCustomEmail = sendBracketEmail, sendStatusNotifications = sendInvitationStatusEmails, sendSessionNotifications = processSessionEmails }) {
const sessionCookie = 'song_showdown_session';
const bracketChatEvents = createBracketChatEvents();
const sessionLifetimeSeconds = 14 * 24 * 60 * 60;
const effectiveBracketStatus = `CASE
  WHEN b.status = 'complete' OR b.completed_at IS NOT NULL THEN 'complete'
  WHEN b.status = 'draft' THEN 'draft'
  WHEN b.start_at IS NOT NULL AND b.start_at <= NOW() THEN 'active'
  WHEN b.start_at IS NOT NULL AND b.start_at > NOW() THEN 'draft'
  ELSE b.status
END`;

function sendJson(response, status, data, origin = 'http://localhost:4200', extraHeaders = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
    ...extraHeaders
  });
  response.end(JSON.stringify(data));
}

function cookieValue(request, name) {
  const cookie = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : null;
}

function passwordSessionCookie(token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${sessionCookie}=${encodeURIComponent(token)}; Path=/; Max-Age=${sessionLifetimeSeconds}; HttpOnly; SameSite=Lax${secure}`;
}

function clearSessionCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${sessionCookie}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function findAuthenticatedUser(request) {
  const token = cookieValue(request, sessionCookie);
  if (!token) return null;
  const [rows] = await pool.execute(
    `SELECT u.user_id AS userId, u.display_name AS displayName, u.email, u.user_role, EXISTS (SELECT 1 FROM bracket_members cm WHERE cm.user_id=u.user_id AND cm.group_id=u.group_id AND cm.bracket_role='commissioner' AND cm.invitation_status='accepted') AS canManageBrackets
     FROM auth_sessions s JOIN users u ON u.user_id = s.user_id
     WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
    [hashSessionToken(token)]
  );
  return rows[0] || null;
}

async function startSession(userId) {
  const token = randomBytes(32).toString('base64url');
  await pool.execute(
    'INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 14 DAY))',
    [hashSessionToken(token), userId]
  );
  return token;
}

function publicUser(user) {
  return { userId: user.userId, displayName: user.displayName, email: user.email, user_role: user.user_role, canManageBrackets: user.user_role==='super' || !!Number(user.canManageBrackets) };
}


let closedWeekFinalization = null;
let closedWeekTimer;
let notificationRun=null;
async function runProgressionTick() {
  // Keep the schedule moving even while a provider is slow or retrying emails.
  await finalizeClosedWeeks();
  if(notificationRun)return notificationRun;
  notificationRun=(async()=>{
    try {await sendSessionNotifications(pool);}
    catch(error) {console.error('Session notifications unavailable. Check the session-email migration and email configuration.',error.code || '');}
  })().finally(()=>{notificationRun=null;});
  return notificationRun;
}
async function finalizeClosedWeeks() {
  if (closedWeekFinalization) return closedWeekFinalization;
  closedWeekFinalization = (async () => {
    let connection;
    let finalizedCount = 0;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      await closeFullyVotedWeeks(connection);
      finalizedCount = await finalizeClosedMatchups(connection);
      await openNextUntimedWeeks(connection);
      await connection.commit();
      if (finalizedCount) console.log(`Recorded ${finalizedCount} winner(s) from closed voting sessions.`);
    } catch (error) {
      if (connection) {
        try { await connection.rollback(); } catch { /* The connection may not have started a transaction. */ }
      }
      console.error('Closed-session winner calculation failed:', error.message);
    } finally {
      connection?.release();
      closedWeekFinalization = null;
    }
  })();
  return closedWeekFinalization;
}

const server = createServer(async (request, response) => {
  const origin = request.headers.origin || '';
  if (!originAllowed(origin, hosting)) {
    sendJson(response, 403, { error: 'This website origin is not allowed.' }, 'null');
    return;
  }
  const send = (status, data, extraHeaders = {}) => sendJson(response, status, data, origin || 'http://localhost:4200', extraHeaders);

  if (request.method === 'OPTIONS') {
    send(204, {});
    return;
  }

  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  // Keep existing links and clients working after the terminology change.
  url.pathname = url.pathname.replace(/^\/api\/family-members(?=\/|$)/, '/api/users');
  if (url.searchParams.has('familyId') && !url.searchParams.has('groupId')) {
    url.searchParams.set('groupId',url.searchParams.get('familyId'));
  }
  if (hosting.staticDirectory && url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
    try { await serveStaticSite(request, response, url.pathname, hosting.staticDirectory); }
    catch (error) {
      console.error('Website asset request failed:', error.message);
      if (!response.headersSent) {response.writeHead(500, {'Content-Type':'text/plain'});response.end('Could not load the website.');}
      else response.destroy();
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/health') {
    try {
      await pool.query('SELECT 1');
      send(200, { ok: true });
    } catch (error) {
      console.error('Database health check failed:', error.message);
      send(503, { error: 'The MySQL server is unavailable. Check that MAMP is running and the .env settings are correct.' });
    }
    return;
  }

  if (url.pathname.startsWith('/api/auth/')) {
    try {
      authRateLimiter.checkRequest(request, url.pathname);
      if (request.method === 'GET' && url.pathname === '/api/auth/session') {
        const user = await findAuthenticatedUser(request);
        send(200, { authenticated: Boolean(user), user: user ? publicUser(user) : null });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/auth/forgot-password') {
        const input = await readAuthInput(request, url.pathname, authRateLimiter);
        const username = typeof input.username === 'string' ? input.username.trim() : '';
        if (!username || username.length > 254) { send(400, { error: 'Enter your account email address.' }); return; }
        if (process.env.NODE_ENV === 'production' && !passwordEmailConfigured()) {
          send(503, { error: 'Password recovery is temporarily unavailable. Contact your administrator.' }); return;
        }
        await requestPasswordReset(pool, username, async delivery => {
          try { await deliverPasswordReset(delivery); }
          catch { console.error('Password reset delivery failed. Check email configuration.'); }
        });
        send(200, { message: 'If an account matches that email, a reset link has been sent.' });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/auth/reset-password') {
        const input = await readAuthInput(request, url.pathname, authRateLimiter);
        await completePasswordReset(pool, typeof input.token === 'string' ? input.token : '', typeof input.password === 'string' ? input.password : '');
        send(200, { reset: true }, { 'Set-Cookie': clearSessionCookie() });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/auth/login') {
        const input = await readAuthInput(request, url.pathname, authRateLimiter);
        const username = typeof input.username === 'string' ? input.username.trim() : '';
        const password = typeof input.password === 'string' ? input.password : '';
        const [rows] = await pool.execute(
          `SELECT user_id AS userId, display_name AS displayName, email, \`user_role\` AS user_role, password_hash AS passwordHash, EXISTS (SELECT 1 FROM bracket_members cm WHERE cm.user_id=u.user_id AND cm.group_id=u.group_id AND cm.bracket_role='commissioner' AND cm.invitation_status='accepted') AS canManageBrackets
           FROM users u WHERE group_id IS NOT NULL AND LOWER(email) = LOWER(?) LIMIT 1`,
          [username]
        );
        const user = rows[0];
        if (!user) { send(401, { error: 'Username or password is incorrect.' }); return; }
        if (!user.passwordHash) { send(409, { error: 'This account needs a password. Request an email link with “Forgot password?” to create one.' }); return; }
        if (!await verifyPassword(password, user.passwordHash)) { send(401, { error: 'Username or password is incorrect.' }); return; }
        const token = await startSession(user.userId);
        send(200, { authenticated: true, user: publicUser(user) }, { 'Set-Cookie': passwordSessionCookie(token) });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/auth/setup-password') {
        const input = await readAuthInput(request, url.pathname, authRateLimiter);
        // Initial setup uses the same emailed, expiring, single-use proof as recovery.
        // Email + password alone can never claim an account or establish a session.
        await completePasswordReset(pool, typeof input.token === 'string' ? input.token : '', typeof input.password === 'string' ? input.password : '');
        send(200, { reset: true }, { 'Set-Cookie': clearSessionCookie() });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
        const token = cookieValue(request, sessionCookie);
        if (token) await pool.execute('UPDATE auth_sessions SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL', [hashSessionToken(token)]);
        send(200, { loggedOut: true }, { 'Set-Cookie': clearSessionCookie() });
        return;
      }

      send(404, { error: 'Authentication route not found.' });
    } catch (error) {
      if (error.status) send(error.status, { error: error.message }, error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
      else {
        console.error('Authentication request failed:', error.message);
        send(500, { error: 'Could not process the authentication request.' });
      }
    }
    return;
  }

  let authenticatedUser = null;
  if (url.pathname.startsWith('/api/')) {
    try { authenticatedUser = await findAuthenticatedUser(request); }
    catch (error) {
      console.error('Session lookup failed:', error.message);
      send(500, { error: 'Could not verify the login session. Check the database migration.' });
      return;
    }
    if (!authenticatedUser) { send(401, { error: 'Please log in to continue.' }); return; }
    const adminOnlyPaths = ['/api/users', '/api/songs', '/api/playlists', '/api/playlist-options'];
    if (adminOnlyPaths.some(path => url.pathname === path || url.pathname.startsWith(`${path}/`))
      && authenticatedUser.user_role !== 'super') {
      send(403, { error: 'Only an admin can access the Manage section.' });
      return;
    }
  }

  const feedbackRoute = url.pathname.match(/^\/api\/site-feedback(?:\/(\d+|archive|delete))?$/);
  if (feedbackRoute) {
    try {
      const userId = authenticatedUser.userId;
      const action = feedbackRoute[1];
      if (!action && request.method === 'POST') {
        send(201, await submitSiteFeedback(pool, userId, await readJson(request)));
      } else if (authenticatedUser.user_role !== 'super') {
        send(403, { error: 'Only supers can review submitted feedback.' });
      } else if (!action && request.method === 'GET') {
        send(200, await listSiteFeedback(pool, userId, url.searchParams.get('before'), url.searchParams.get('archived') === '1', url.searchParams.get('snapshotAt')), { 'Cache-Control': 'no-store' });
      } else if ((action === 'archive' || action === 'delete') && request.method === 'POST') {
        send(200, await updateSiteFeedback(pool, userId, await readJson(request), action === 'delete'));
      } else if (action && request.method === 'DELETE') {
        send(200, await deleteSiteFeedback(pool, userId, Number(action)));
      } else {
        send(405, { error: 'That action is unavailable for site feedback.' });
      }
    } catch (error) {
      if (!error.status) console.error('Site feedback request failed:', error.code ?? error.name);
      send(error.status || 500, { error: error.status ? error.message : 'Could not process site feedback. Try again.' });
    }
    return;
  }

  const chatRoute = url.pathname.match(/^\/api\/brackets\/(\d+)\/chat(?:\/(events))?$/);
  if (chatRoute && ['GET','POST','PUT'].includes(request.method)) {
    const bracketId = Number(chatRoute[1]);
    try {
      if (chatRoute[2]) {
        if (request.method !== 'GET') { send(405, { error: 'Use GET for bracket chat events.' }); return; }
        await getBracketChatUnread(pool, authenticatedUser.userId, bracketId);
        bracketChatEvents.subscribe(bracketId, response, origin || 'http://localhost:4200');
      } else if (request.method === 'GET') {
        send(200, await getBracketChat(pool, authenticatedUser.userId, bracketId, url.searchParams), { 'Cache-Control': 'no-store' });
      } else if (request.method === 'PUT') {
        send(200, await markBracketChatRead(pool, authenticatedUser.userId, bracketId, await readJson(request)));
        bracketChatEvents.publish(bracketId);
      } else {
        send(201, await postBracketChatMessage(pool, authenticatedUser.userId, bracketId, await readJson(request)));
        bracketChatEvents.publish(bracketId);
      }
    } catch (error) {
      if (!error.status) console.error('Bracket chat request failed:', error.code ?? error.name);
      send(error.status || 500, { error: error.status ? error.message : 'Could not access bracket chat. Try again.' });
    }
    return;
  }

  if (authenticatedUser?.user_role !== 'super' && url.pathname.startsWith('/api/admin/brackets')) {
    const scoped = /^\/api\/admin\/brackets\/\d+(?:\/|$)/.test(url.pathname);
    const list = request.method === 'GET' && url.pathname === '/api/admin/brackets';
    const roster = request.method === 'GET' && url.pathname === '/api/admin/brackets/participants' && url.searchParams.has('bracketId');
    if ((!scoped && !list && !roster) || request.method === 'DELETE' && /^\/api\/admin\/brackets\/\d+$/.test(url.pathname) || /\/duplicate$/.test(url.pathname)) {
      send(403,{error:'Only a super user can create, duplicate, or delete brackets and manage group accounts.'}); return;
    }
  }

  const invitationRoute = url.pathname.match(/^\/api\/brackets\/(\d+)\/invitation$/);
  if (invitationRoute && ['GET','POST'].includes(request.method)) {
    let connection;
    try {
      const id = Number(invitationRoute[1]);
      if (request.method === 'GET') send(200, await getBracketInvitation(pool,id,authenticatedUser.userId));
      else {
        const input = await readJson(request);
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const result = await respondToInvitation(connection,id,authenticatedUser.userId,input.response);
        await connection.commit(); send(200,result);
      }
    } catch(error) {
      if(connection) await connection.rollback();
      send(error.status || 500,{error:error.status ? error.message : 'Could not process invitation.'});
    } finally { connection?.release(); }
    return;
  }

  let bracketAccess = null;
  if (authenticatedUser) {
    try { bracketAccess = await authorizeBracketRequest(pool, authenticatedUser.userId, request.method, url.pathname); }
    catch (error) {
      if (!error.status) console.error('Bracket authorization failed:', error.message);
      send(error.status || 500, { error: error.status ? error.message : 'Could not check bracket access.' });
      return;
    }
  }

  const logoSearchPath = /^\/api\/admin\/brackets(?:\/\d+)?\/logo-search$/.test(url.pathname);
  if (request.method === 'GET' && logoSearchPath) {
    const query = (url.searchParams.get('q') ?? '').trim();
    if (query.length < 2 || query.length > 200) {
      send(400, { error: 'Enter a search term between 2 and 200 characters.' });
      return;
    }
    try {
      send(200, { results: await searchCommonsLogos(query) });
    } catch (error) {
      if (error instanceof CommonsLogoSearchError) send(error.status, { error: error.message });
      else send(502, { error: 'Could not search Wikimedia Commons. Please try again.' });
    }
    return;
  }

  if (request.method === 'GET' && /^\/api\/admin\/brackets(?:\/\d+)?\/spotify-album-tracks$/.test(url.pathname)) {
    try {
      const tracks = await loadSpotifyAlbumTracks(url.searchParams.get('albumId') ?? '');
      send(200, {tracks});
    } catch (error) {
      if (error instanceof SpotifySearchError) send(error.status, {error:error.message});
      else send(502, {error:'Could not load album tracks from Spotify.'});
    }
    return;
  }
  const spotifySearchPath = url.pathname === '/api/admin/brackets/spotify-search'
    || /^\/api\/admin\/brackets\/\d+\/spotify-search$/.test(url.pathname);
  if (request.method === 'GET' && spotifySearchPath) {
    const query = (url.searchParams.get('q') ?? '').trim();

    if (query.length < 2 || query.length > 200) {
      send(400, { error: 'Enter a search term between 2 and 200 characters.' });
      return;
    }

    try {
      send(200, { tracks: await searchSpotifyTracks(query) });
    } catch (error) {
      if (error instanceof SpotifySearchError) {
        send(error.status, { error: error.message });
      } else {
        send(502, { error: 'Could not reach Spotify. Please try again.' });
      }
    }
    return;
  }
  if (request.method === 'GET' && /^\/api\/admin\/brackets(?:\/\d+)?\/youtube-search$/.test(url.pathname)) {
    const title = (url.searchParams.get('title') ?? '').trim();
    const artist = (url.searchParams.get('artist') ?? '').trim();
    if (!title || title.length > 200 || !artist || artist.length > 160) {
      send(400, { error: 'Enter a valid song title and artist.' });
      return;
    }
    try {
      send(200, await searchYouTubeVideos(title, artist));
    } catch (error) {
      if (error instanceof YouTubeSearchError) {
        send(error.status, { error: error.message });
      } else {
        send(502, { error: 'Could not reach YouTube. You can enter a URL manually.' });
      }
    }
    return;
  }
  if(/^\/api\/(?:users|songs|playlists)(?:\/\d+)?$/.test(url.pathname)||url.pathname==='/api/playlist-options') {
    let connection;
    try{
      const [[owner]]=await pool.execute('SELECT group_id FROM users WHERE user_id=?',[authenticatedUser.userId]);
      if(!owner?.group_id){send(403,{error:'Your account is not connected to a group.'});return;}
      const requestedGroup=url.searchParams.get('groupId');if(requestedGroup&&Number(requestedGroup)!==Number(owner.group_id)){send(403,{error:'This group is not available to your account.'});return;}
      const input=['POST','PUT'].includes(request.method)?await readJson(request):{};
      connection=await pool.getConnection();await connection.beginTransaction();
      if(url.pathname.startsWith('/api/users') && request.method!=='GET')await connection.execute('SELECT group_id FROM user_groups WHERE group_id=? FOR UPDATE',[owner.group_id]);
      const result=await adminPageRequest(connection,{path:url.pathname,method:request.method,input,groupId:Number(owner.group_id),userId:authenticatedUser.userId});await connection.commit();send(request.method==='POST'?201:200,result);
    }catch(error){if(connection)await connection.rollback();send(error.status||400,{error:error.code==='ER_DUP_ENTRY'?'That record already exists.':error.message});}
    finally{connection?.release();}return;
  }

  if (url.pathname.startsWith('/api/admin/brackets')) {
    try {
      const groupId = Number((await pool.execute('SELECT group_id FROM users WHERE user_id = ?', [authenticatedUser.userId]))[0][0]?.group_id);
      if (!groupId) { send(400, { error: 'Your account is not connected to a group.' }); return; }
      const logoRoute = url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/logo$/);
      if (request.method === 'PUT' && logoRoute) {
        const bracketId = Number(logoRoute[1]);
        const input = await readJson(request);
        if (!input || !Object.hasOwn(input,'logoUrl')) {
          send(400,{error:'Provide a logo URL or null to remove it.'}); return;
        }
        const logoUrl = parseBracketLogoUrl(input.logoUrl);
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const [[bracket]] = await connection.execute(
            'SELECT status,completed_at FROM brackets WHERE bracket_id=? AND group_id=? FOR UPDATE',[bracketId,groupId]);
          if (!bracket) { await connection.rollback(); send(404,{error:'Bracket not found.'}); return; }
          if (bracket.status!=='complete' && !bracket.completed_at) {
            await connection.rollback(); send(409,{error:'Use Save changes to update an unfinished bracket.'}); return;
          }
          await saveBracketLogo(connection,bracketId,logoUrl,input.logoAttribution);
          await connection.commit();
          send(200,{saved:true});
        } catch(error) { await connection.rollback(); throw error; }
        finally { connection.release(); }
        return;
      }
      const visibilityRoute = url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/first-round-visibility$/);
      if (visibilityRoute && request.method === 'PUT') {
        const { showFullFirstRound } = await readJson(request);
        if (typeof showFullFirstRound !== 'boolean') {
          send(400, { error: 'Choose whether to show the full first round.' });
          return;
        }
        await pool.execute('UPDATE brackets SET show_full_first_round=? WHERE bracket_id=? AND group_id=?',
          [showFullFirstRound, Number(visibilityRoute[1]), groupId]);
        send(200, { showFullFirstRound });
        return;
      }
      const emailSettingsRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/automatic-emails$/);
      if (emailSettingsRoute && request.method==='PUT') {
        const input=await readJson(request);
        if(typeof input.automaticEmailsDisabled!=='boolean'){send(400,{error:'Choose whether to disable automatic emails.'});return;}
        await saveAutomaticEmailSetting(pool,Number(emailSettingsRoute[1]),input.automaticEmailsDisabled);
        send(200,{automaticEmailsDisabled:input.automaticEmailsDisabled});return;
      }
      const emailRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/email$/);
      if (emailRoute && request.method==='POST') {
        try { send(200,await sendCustomEmail(pool,Number(emailRoute[1]),await readJson(request))); }
        catch(error) {send(error.status||500,{error:error.status?error.message:'Could not send the bracket email.'});}
        return;
      }
      const inviteAdminRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/invitations$/);
      if (inviteAdminRoute && ['GET','POST'].includes(request.method)) {
        const id=Number(inviteAdminRoute[1]);
        const delivery=request.method==='POST' ? await sendInvitations(pool,id) : undefined;
        send(200,{participants:await listBracketInvitations(pool,id),delivery});return;
      }
      const participantsRoute=url.pathname.match(/^\/api\/admin\/brackets(?:\/(\d+))?\/participants$/);
      if(participantsRoute && request.method==='PUT') {
        const input=await readJson(request),connection=await pool.getConnection();
        let result;
        try {
          await connection.beginTransaction();
          result=await saveBracketParticipants(connection,{bracketId:Number(participantsRoute[1])||null,groupId,userId:authenticatedUser.userId,input,canAssignRoles:authenticatedUser.user_role==='super'});
          await connection.commit();
        } catch(error) {await connection.rollback();send(error.code==='ER_DUP_ENTRY'?409:error.status||400,{error:error.code==='ER_DUP_ENTRY'?'That email is already in use.':error.message});return;}
        finally {connection.release();}
        const {statusNotifications=[],...saved}=result;
        let statusEmails;
        try {statusEmails=await sendStatusNotifications(statusNotifications);}
        catch {statusEmails={sent:0,failed:statusNotifications.length};console.error('Invitation status notification failed.');}
        let invitations;
        try {invitations=await sendInvitations(pool,result.bracketId);}
        catch {invitations={sent:0,failed:1};}
        send(200,{...saved,invitations,statusEmails});return;
      }
      const albumRoute=url.pathname.match(/^\/api\/admin\/brackets(?:\/(\d+))?\/albums(?:\/(\d+))?$/);
      if(albumRoute && request.method==='DELETE' && albumRoute[1] && albumRoute[2]) {
        const connection=await pool.getConnection();
        try{await connection.beginTransaction();const result=await removeBracketAlbum(connection,{bracketId:Number(albumRoute[1]),albumId:Number(albumRoute[2]),groupId});await connection.commit();send(200,result);}
        catch(error){await connection.rollback();send(error.status||500,{error:error.status?error.message:'Could not remove album.'});}
        finally{connection.release();}return;
      }
      if(albumRoute && ['POST','PUT'].includes(request.method)) {
        const input=await readJson(request),connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result=await saveBracketAlbum(connection,{bracketId:Number(albumRoute[1])||null,albumId:Number(albumRoute[2])||null,groupId,userId:authenticatedUser.userId,input});
          await connection.commit();send(200,result);
        } catch(error) {await connection.rollback();send(error.status||500,{error:error.status?error.message:'Could not save album.'});}
        finally {connection.release();}
        return;
      }
      const ballotEditorRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/matchups\/(\d+)\/ballots$/);
      if(ballotEditorRoute && ['GET','PUT'].includes(request.method)) {
        const bracketId=Number(ballotEditorRoute[1]),matchupId=Number(ballotEditorRoute[2]);
        const input=request.method==='PUT'?await readJson(request):null;
        const connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result=request.method==='PUT'?await saveAdminBallots(connection,bracketId,matchupId,groupId,input):await loadAdminBallots(connection,bracketId,matchupId,groupId);
          await connection.commit(); send(200,result);
        } catch(error) { await connection.rollback(); send(error.status||500,{error:error.status?error.message:'Could not save matchup ballots.',requiresReset:!!error.requiresReset}); if(!error.status) console.error('Admin ballot edit failed:',error.message); }
        finally {connection.release();}
        return;
      }
      const pauseRoute = url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/(pause|resume)$/);
      if(request.method==='GET' && pauseRoute?.[2]==='resume') {
        try { send(200,await getResumeSchedule(pool,Number(pauseRoute[1]),groupId)); }
        catch(error) { send(error.status||500,{error:error.message}); }
        return;
      }
      if (request.method === 'POST' && pauseRoute) {
        // Pause has no payload; only scheduled resume needs JSON.
        const input=pauseRoute[2]==='resume' ? await readJson(request) : {};
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = pauseRoute[2]==='resume' && input.sessions !== undefined
            ? await resumeWithSchedule(connection,Number(pauseRoute[1]),groupId,input)
            : await setBracketPaused(connection,Number(pauseRoute[1]),groupId,pauseRoute[2] === 'pause');
          await connection.commit(); send(200,result);
        } catch (error) { await connection.rollback(); send(error.status || 500,{error:error.message}); }
        finally { connection.release(); }
        return;
      }
      const songsRoute = url.pathname.match(/^\/api\/admin\/brackets(?:\/(\d+))?\/songs$/);
      if (request.method === 'PUT' && songsRoute) {
        const input = await readJson(request);
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = await saveBracketSongs(connection, { bracketId: Number(songsRoute[1]) || null, groupId, userId: authenticatedUser.userId, input });
          await connection.commit(); send(200, result);
        } catch (error) { await connection.rollback(); send(error.status || 400, { error: error.message, requiresReset:!!error.requiresReset }); }
        finally { connection.release(); }
        return;
      }
      if (request.method === 'PUT' && url.pathname === '/api/admin/brackets/participants/emails') {
        const input = await readJson(request);
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = await saveParticipantEmails(connection, groupId, input);
          await connection.commit(); send(200, result);
        } catch (error) {
          await connection.rollback();
          send(error.code === 'ER_DUP_ENTRY' ? 409 : error.status || 400, {error:error.code === 'ER_DUP_ENTRY' ? 'That email address is already used by another user. Each user needs a unique email address.' : error.message});
        } finally {connection.release();}
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/brackets/participants') {
        if(authenticatedUser.user_role!=='super') await authorizeBracket(pool,authenticatedUser.userId,Number(url.searchParams.get('bracketId')),{manageOnly:true});
        const [members] = await pool.execute('SELECT user_id AS userId,display_name AS displayName,email FROM users WHERE group_id=? ORDER BY display_name',[groupId]);
        send(200,{members}); return;
      }
      const duplicateRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/duplicate$/);
      if(duplicateRoute && request.method==='POST') {
        const input=await readJson(request),connection=await pool.getConnection();
        try{await connection.beginTransaction();const result=await duplicateBracket(connection,{bracketId:Number(duplicateRoute[1]),groupId,userId:authenticatedUser.userId,input});await connection.commit();send(201,result);}
        catch(error){await connection.rollback();send(error.status||400,{error:error.message});}
        finally{connection.release();}return;
      }
      const randomizationRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/randomization$/);
      if(randomizationRoute && request.method==='PUT') {
        const input=await readJson(request),connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          await saveUndrawnBracketRandomization(connection,{bracketId:Number(randomizationRoute[1]),groupId,mode:input?.randomizationMode});
          await connection.commit();
          send(200,{saved:true});
        } catch(error) {
          await connection.rollback();
          send(error.status||500,{error:error.status?error.message:'Could not save song randomization.'});
        } finally {connection.release();}
        return;
      }
      const draftSessionRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/session-settings$/);
      if(draftSessionRoute && request.method==='PUT') {
        const input=await readJson(request),connection=await pool.getConnection();
        try{await connection.beginTransaction();const result=await saveDraftSessionSettings(connection,{bracketId:Number(draftSessionRoute[1]),groupId,userId:authenticatedUser.userId,input});await connection.commit();send(200,result);}
        catch(error){await connection.rollback();send(error.status||400,{error:error.message});}
        finally{connection.release();}return;
      }
      const sessionPlaylistsRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/session-playlists$/);
      if(sessionPlaylistsRoute && request.method==='PUT') {
        const input=await readJson(request),connection=await pool.getConnection();
        try {await connection.beginTransaction();const result=await updateBracketSessionPlaylists(connection,Number(sessionPlaylistsRoute[1]),groupId,input.sessionPlaylists);await connection.commit();send(200,result);}
        catch(error){await connection.rollback();send(error.status||500,{error:error.status?error.message:'Could not save session playlists.'});}
        finally{connection.release();}return;
      }
      const revertSessionRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/sessions\/revert$/);
      if(revertSessionRoute && request.method==='POST') {
        const input=await readJson(request),connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result=await revertManagedSession(connection,Number(revertSessionRoute[1]),groupId,input);
          await connection.commit();
          send(200,result);
        } catch(error) {
          await connection.rollback();
          send(error.status||500,{error:error.status?error.message:'Could not revert the session.'});
        } finally { connection.release(); }
        return;
      }
      const sessionsRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/sessions$/);
      if(sessionsRoute && ['GET','PUT'].includes(request.method)) {
        const bracketId=Number(sessionsRoute[1]);
        if(request.method==='GET'){try{const data=await getManagedSessions(pool,bracketId,groupId);const matchups=await getSessionPlaylistMatchups(pool,bracketId);send(200,{...data,sessions:data.sessions.map(session=>({...session,matchups:matchups.filter(match=>match.weekNumber===session.weekNumber)}))});}catch(error){send(error.status||400,{error:error.message});}return;}
        const input=await readJson(request),connection=await pool.getConnection();
        try{await connection.beginTransaction();const result=await saveManagedSessions(connection,bracketId,groupId,input,{allowCompleted:authenticatedUser.user_role==='super'});await connection.commit();send(200,result);}
        catch(error){await connection.rollback();send(error.status||400,{error:error.message});}
        finally{connection.release();}return;
      }
      const advanceRoute=url.pathname.match(/^\/api\/admin\/brackets\/(\d+)\/advance-week$/);
      if(advanceRoute && ['GET','POST'].includes(request.method)) {
        const bracketId=Number(advanceRoute[1]);
        if(request.method==='GET') {try{send(200,await getAdvanceWeekPlan(pool,bracketId,groupId));}catch(error){send(error.status||400,{error:error.message});}return;}
        const input=await readJson(request),connection=await pool.getConnection();
        try {await connection.beginTransaction();const result=await advanceWeek(connection,bracketId,groupId,input);await connection.commit();send(200,result);}
        catch(error){await connection.rollback();send(error.status||400,{error:error.message});}
        finally{connection.release();}return;
      }
      const draftRoute = url.pathname.match(/^\/api\/admin\/brackets(?:\/(\d+))?\/draft$/);
      if(draftRoute && ['POST','PUT'].includes(request.method)) {
        const input=await readJson(request),connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          if (authenticatedUser.user_role!=='super') await saveBracketRoles(connection,Number(draftRoute[1]),input.participantIds??[],input.participantRoles,false);
          const result=await saveBracketDraft(connection,{bracketId:draftRoute[1]?Number(draftRoute[1]):null,groupId,userId:authenticatedUser.userId,input});
          await connection.commit();send(draftRoute[1]?200:201,result);
        } catch(error){await connection.rollback();send(error.status||400,{error:error.message});}
        finally{connection.release();}
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/brackets') {
        const [rows] = await pool.execute(
          `SELECT b.bracket_id AS bracketId,b.title,b.artist,b.logo_url AS logoUrl,b.logo_attribution AS logoAttribution,b.draft_settings AS draftSettings,${effectiveBracketStatus} AS status,b.start_at AS startAt,b.paused_at AS pausedAt,
                  b.songs_per_session AS songsPerSession,b.session_duration_minutes AS sessionDurationMinutes,b.tiebreaker_option AS tiebreakerOption,b.automatic_emails_disabled AS automaticEmailsDisabled,b.anonymous,b.seeding_size AS seedingSize,b.randomization_mode AS randomizationMode,DATE_FORMAT(b.finale_at,'%Y-%m-%d') AS finaleAt,b.finale_start_round AS finaleStartRound,
                  COUNT(DISTINCT bs.bracket_song_id) AS songCount
           FROM brackets b LEFT JOIN bracket_songs bs ON bs.bracket_id=b.bracket_id
           WHERE b.group_id=? AND (?='super' OR EXISTS (SELECT 1 FROM bracket_members cm WHERE cm.bracket_id=b.bracket_id AND cm.user_id=? AND cm.bracket_role='commissioner' AND cm.invitation_status='accepted')) GROUP BY b.bracket_id ORDER BY b.created_at DESC`, [groupId,authenticatedUser.user_role,authenticatedUser.userId]);
        send(200, { brackets: rows.map(bracketListRecord) }); return;
      }
      if (request.method === 'GET' && /^\/api\/admin\/brackets\/\d+$/.test(url.pathname)) {
        const id = Number(url.pathname.split('/').at(-1));
        const [rows] = await pool.execute(
          `SELECT b.bracket_id AS bracketId,b.title,b.artist,b.logo_url AS logoUrl,b.logo_attribution AS logoAttribution,b.draft_settings AS draftSettings,${effectiveBracketStatus} AS status,b.start_at AS startAt,b.paused_at AS pausedAt,
                  b.songs_per_session AS songsPerSession,b.session_duration_minutes AS sessionDurationMinutes,b.tiebreaker_option AS tiebreakerOption,b.automatic_emails_disabled AS automaticEmailsDisabled,b.voting_reminder_hours AS votingReminderHours,b.anonymous,b.seeding_size AS seedingSize,b.randomization_mode AS randomizationMode,DATE_FORMAT(b.finale_at,'%Y-%m-%d') AS finaleAt,b.finale_start_round AS finaleStartRound
           FROM brackets b WHERE b.bracket_id=? AND b.group_id=?`, [id,groupId]);
        if (!rows.length) { send(404, { error:'Bracket not found.' }); return; }
        const [[songs],[members],[rounds]] = await Promise.all([
          pool.execute('SELECT bs.bracket_song_id AS bracketSongId,bs.position,bs.bracket_album_id AS albumId,bs.seed_number AS seed,bs.assigned_seed AS assignedSeed,bs.medley_tracks AS medleyTracks,s.title,s.artist,s.category,COALESCE(ba.title,s.album) AS album,CASE WHEN ba.bracket_album_id IS NOT NULL THEN ba.year ELSE s.year END AS year,s.youtube_url AS youtubeUrl,s.spotify_url AS spotifyUrl,CASE WHEN ba.bracket_album_id IS NOT NULL THEN ba.album_cover_url ELSE s.album_cover_url END AS albumCoverUrl FROM bracket_songs bs JOIN songs s ON s.song_id=bs.song_id LEFT JOIN bracket_albums ba ON ba.bracket_id=bs.bracket_id AND ba.bracket_album_id=bs.bracket_album_id WHERE bs.bracket_id=? ORDER BY bs.position,bs.bracket_song_id',[id]),
          pool.execute('SELECT user_id AS userId,bracket_role FROM bracket_members WHERE bracket_id=? ORDER BY user_id',[id]),
          pool.execute('SELECT MAX(round_number) AS roundCount FROM bracket_rounds WHERE bracket_id=?',[id])
        ]);
        const lockedSongIds=await getSongOrderLocks(pool,id);
        const restored=restoreBracketDraft(rows[0],songs.map(song=>({...song,reorderLocked:lockedSongIds.has(Number(song.bracketSongId))})));
        send(200, { bracket: { ...rows[0], automaticEmailsDisabled:!!rows[0].automaticEmailsDisabled, ...restored.settings, albums:await getBracketAlbums(pool,id), sessionPlaylists:restored.settings.sessionPlaylists??await getSessionPlaylists(pool,id), songCount:restored.settings.songCount??(rounds[0].roundCount ? 2 ** Number(rounds[0].roundCount) : Math.max(16,2 ** Math.ceil(Math.log2(songs.length || 1)))), songs:restored.songs.map(song=>({...song,category:song.category??'',album:song.album??'',youtubeUrl:song.youtubeUrl??'',spotifyUrl:song.spotifyUrl??'',albumCoverUrl:song.albumCoverUrl??''})), songList:songs.map(song=>song.title).join('\n'), canAssignRoles:authenticatedUser.user_role==='super', participantRoles:restored.settings.participantRoles??Object.fromEntries(members.map(member=>[member.userId,member.bracket_role])), participantIds:restored.settings.participantIds??members.map(member=>Number(member.userId)) } }); return;
      }
      if (['POST','PUT'].includes(request.method) && (url.pathname === '/api/admin/brackets' || /^\/api\/admin\/brackets\/\d+$/.test(url.pathname))) {
        const input = await readJson(request), isUpdate = request.method === 'PUT';
        const title = String(input.title ?? '').trim();
        const logoUrl = parseBracketLogoUrl(input.logoUrl);
        const tiebreakerOption = input.tiebreakerOption ?? 'admin_pick';
        const randomizationMode=input.randomizationMode ?? null;
        if(randomizationMode!==null && !randomizationModes.includes(randomizationMode)) {send(400,{error:'Choose a valid song randomization option.'});return;}
        if(input.automaticEmailsDisabled!==undefined && typeof input.automaticEmailsDisabled!=='boolean'){send(400,{error:'Choose whether to disable automatic emails.'});return;}
        const anonymous=input.anonymous ?? null;
        if(anonymous!==null && typeof anonymous!=='boolean') {send(400,{error:'Anonymous must be true or false.'});return;}
        if (!tiebreakerOptions.includes(tiebreakerOption)) { send(400, { error: 'Choose a valid tiebreaker option.' }); return; }
        let id = isUpdate ? Number(url.pathname.split('/').at(-1)) : null;
        if(id && input.songs) input.songs=await resolveSongAlbums(pool,id,input.songs);
        const allowedCounts = [4,8,16,32,64,128], count=Number(input.songCount), sessionSize=Number(input.songsPerSession), duration=input.sessionDurationMinutes===null?null:Number(input.sessionDurationMinutes);
        validateVotingReminderHours(input.votingReminderHours,duration);
        const finalePlan=parseFinalePlan(input,count,input.startAt);
        let seedingSize;
        try { seedingSize = input.seedingSize === undefined ? undefined : parseSeedingSize(input.seedingSize,count); } catch(error) {send(400,{error:error.message});return;}
        const songDetails = Array.isArray(input.songs) ? input.songs : null;
        for (const song of songDetails ?? []) serializeMedley(song?.medleyTracks);
        if (songDetails && songDetails.some(song => !song || typeof song.title !== 'string' || !song.title.trim() || song.title.length > 200 || ['artist','category','album','youtubeUrl','spotifyUrl','albumCoverUrl'].some(key => song[key] != null && typeof song[key] !== 'string') || (song.artist?.length ?? 0) > 160 || (song.category?.length ?? 0) > 255 || (song.album?.length ?? 0) > 200 || (song.year != null && (!Number.isInteger(song.year) || song.year < 1 || song.year > 9999)) || ['youtubeUrl','spotifyUrl','albumCoverUrl'].some(key => song[key] && (song[key].length > 2048 || !/^https?:\/\/[^\s]+$/i.test(song[key]))))) {
          send(400, { error: 'Enter valid song details, a year from 1 to 9999, and HTTP or HTTPS song links.' }); return;
        }
        const titles = songDetails ? songDetails.map(song => song.title.trim()) : typeof input.songList === 'string' ? input.songList.split(/\r?\n/).map(s=>s.trim()).filter(Boolean) : [];
        let seeds,seedError;
        try { seeds = assignSongSeeds(songDetails ?? titles.map(() => ({}))); }
        catch (error) { if(!id){send(400,{error:error.message});return;}seedError=error; }
        const participants = Array.isArray(input.participantIds) ? [...new Set(input.participantIds.map(Number))] : [];
        if (title.length>160 || !String(input.artist||'').trim() || String(input.artist).trim().length>160 || !allowedCounts.includes(count) || titles.length!==count || new Set(titles.map(s=>s.toLocaleLowerCase())).size!==count || ![2,4,8].includes(sessionSize) || (duration!==null && (!Number.isInteger(duration) || duration<1)) || !participants.length || !input.startAt) {
          send(400,{error:'Fill in the theme, start date, session settings, participants, and exactly the selected number of unique songs. Title and Theme can each be up to 160 characters.'}); return;
        }
        const connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const existingSongIds=new Map();
          const existingMedleys=new Map();
          let restartSeededSchedule=false;
          let sessionPlaylists=input.sessionPlaylists;
          if (id) {
            const [exists]=await connection.execute('SELECT * FROM brackets WHERE bracket_id=? AND group_id=? FOR UPDATE',[id,groupId]);
            if (!exists.length) { await connection.rollback(); send(404,{error:'Bracket not found.'}); return; }
            if (input.votingReminderHours===undefined) validateVotingReminderHours(exists[0].voting_reminder_hours,duration);
            if(input.sessionSchedule!==undefined) {
              const current=await getManagedSessions(connection,id,groupId,true);
              if(current.sessions.length && input.sessionScheduleRevision!==current.revision) {await connection.rollback();send(409,{error:'Session dates or results changed while this form was open. Close and reopen the bracket form before saving.'});return;}
            }
            sessionPlaylists ??= await getSessionPlaylists(connection,id);
            const [existingEntries]=await connection.execute('SELECT bs.bracket_song_id,bs.song_id,bs.seed_number,bs.assigned_seed,bs.medley_tracks,s.title FROM bracket_songs bs JOIN songs s ON s.song_id=bs.song_id WHERE bs.bracket_id=? ORDER BY bs.position,bs.bracket_song_id',[id]);
            for (const entry of existingEntries) {
              existingSongIds.set(Number(entry.bracket_song_id),Number(entry.song_id));
              existingMedleys.set(Number(entry.bracket_song_id),entry.medley_tracks);
            }
            seedingSize ??= input.seedingSize === null ? null : exists[0].seeding_size;
            try {validateSeedTiebreaker(tiebreakerOption,seedingSize);validateAssignedSeeds(songDetails??[],seedingSize,count);}catch(error){await connection.rollback();send(400,{error:error.message});return;}
            const liveInput={...input,title,seedingSize,...(finalePlan??{}),titles,participantIds:participants,tiebreakerOption,anonymous:anonymous??!!exists[0].anonymous,randomizationMode:randomizationMode??exists[0].randomization_mode,sessionDurationMinutes:duration};
            const unchangedLegacySeeds=songDetails?.every(song=>{const entry=existingEntries.find(entry=>Number(entry.bracket_song_id)===song.bracketSongId);return entry && (song.seed==null || Number(song.seed)===Number(entry.seed_number));});
            if(canPreserveBracketStructure(exists[0],existingEntries,liveInput)) {
              if(unchangedLegacySeeds)seeds=existingEntries.map(entry=>Number(entry.seed_number));
              else if(seedError)throw seedError;
              await applyLiveBracketEdit(connection,exists[0],existingEntries,liveInput,seeds);
              await saveAutomaticEmailSetting(connection,id,input.automaticEmailsDisabled);
              await saveVotingReminderSetting(connection,id,input.votingReminderHours);
              if (input.logoUrl !== undefined) await saveBracketLogo(connection,id,logoUrl,input.logoAttribution);
              await connection.execute("UPDATE brackets SET status=CASE WHEN status='draft' THEN 'active' ELSE status END,draft_settings=NULL WHERE bracket_id=?",[id]);
              await applySubmittedSessionSchedule(connection,id,groupId,input.sessionSchedule,{allowCompleted:authenticatedUser.user_role==='super'});
              await saveSessionPlaylists(connection,id,sessionPlaylists);
              await saveBracketRoles(connection,id,participants,input.participantRoles,authenticatedUser.user_role==='super');
              await connection.commit(); const invitations=await sendInvitations(pool,id); send(200,{bracketId:id,saved:true,historyPreserved:true,invitations}); return;
            }
            if(seedError){if(unchangedLegacySeeds)seeds=assignSongSeeds(titles.map(()=>({})));else throw seedError;}
            const [activity]=await connection.execute('SELECT (SELECT COUNT(*) FROM votes WHERE bracket_id=?) + (SELECT COUNT(*) FROM bracket_finale_sessions WHERE bracket_id=?) + (SELECT COUNT(*) FROM matchups WHERE bracket_id=? AND winner_entry_id IS NOT NULL) AS total',[id,id,id]);
            const hasHistory=Number(activity[0].total)>0;
            restartSeededSchedule=hasHistory && hasSeedingChanges(exists[0],existingEntries,liveInput);
            if (restartSeededSchedule) {
              const newStart=new Date(input.startAt).getTime();
              const oldStart=new Date(exists[0].start_at).getTime();
              if (input.resetHistory!==true || !(newStart>Date.now()) || Math.floor(newStart/60000)===Math.floor(oldStart/60000)) {
                await connection.rollback();
                send(409,{requiresReset:true,requiresNewStart:true,error:'Changing seeds requires a rebuild. Choose a new future start date and time for Session 1 before clearing votes, results, and Finale Mode progress.'});
                return;
              }
            } else if (hasHistory && input.resetHistory!==true) {
              await connection.rollback();
              send(409,{requiresReset:true,error:'Changing the start date, matchup grouping, randomization option, seeding, or tournament field requires rebuilding the bracket. This will clear all recorded votes, results, and Finale Mode progress. Other settings can be changed while preserving voting history.'});
              return;
            }
            if (input.resetHistory===true) {
              await connection.execute('DELETE FROM votes WHERE bracket_id=?',[id]);
              await connection.execute('DELETE FROM bracket_finale_sessions WHERE bracket_id=?',[id]);
              await connection.execute('UPDATE brackets SET completed_at=NULL,paused_at=NULL WHERE bracket_id=?',[id]);
            }
            await connection.execute('UPDATE matchups SET next_matchup_id=NULL,next_slot=NULL WHERE bracket_id=?',[id]);
            await connection.execute('DELETE FROM matchups WHERE bracket_id=?',[id]);
            await connection.execute('DELETE FROM bracket_playlists WHERE bracket_id=? AND week_id IS NOT NULL',[id]);
            await connection.execute('DELETE FROM bracket_weeks WHERE bracket_id=?',[id]);
            await connection.execute('DELETE FROM bracket_rounds WHERE bracket_id=?',[id]);
            await connection.execute('DELETE FROM bracket_songs WHERE bracket_id=?',[id]);
            // Preserve invitation responses when rebuilding tournament structure.
            await connection.execute('UPDATE brackets SET paused_at=NULL,status=\'active\',title=?,artist=?,start_at=?,songs_per_session=?,session_duration_minutes=?,tiebreaker_option=?,anonymous=?,randomization_mode=? WHERE bracket_id=?',[title,String(input.artist).trim(),new Date(input.startAt),sessionSize,duration,tiebreakerOption,anonymous??!!exists[0].anonymous,randomizationMode??exists[0].randomization_mode,id]);
          } else {
            seedingSize ??= null;
            try {validateSeedTiebreaker(tiebreakerOption,seedingSize);validateAssignedSeeds(songDetails??[],seedingSize,count);}catch(error){await connection.rollback();send(400,{error:error.message});return;}
            const [res]=await connection.execute("INSERT INTO brackets (group_id,created_by_user_id,title,artist,start_at,songs_per_session,session_duration_minutes,tiebreaker_option,anonymous,randomization_mode,status) VALUES (?,?,?,?,?,?,?,?,?,?,'active')",[groupId,authenticatedUser.userId,title,String(input.artist).trim(),new Date(input.startAt),sessionSize,duration,tiebreakerOption,anonymous??false,randomizationMode??'none']);
            id=res.insertId;
          }
          await saveAutomaticEmailSetting(connection,id,input.automaticEmailsDisabled);
          await saveVotingReminderSetting(connection,id,input.votingReminderHours);
          await connection.execute('UPDATE brackets SET seeding_size=?,draft_settings=NULL WHERE bracket_id=?',[seedingSize??null,id]);
          if (input.logoUrl !== undefined) await saveBracketLogo(connection,id,logoUrl,input.logoAttribution);
          if(finalePlan!==undefined) await connection.execute('UPDATE brackets SET finale_at=?,finale_start_round=? WHERE bracket_id=?',[finalePlan.finaleAt,finalePlan.finaleStartRound,id]);
          const [memberRows]=await connection.execute(`SELECT user_id FROM users WHERE group_id=? AND user_id IN (${participants.map(()=>'?').join(',')})`,[groupId,...participants]);
          if (memberRows.length!==participants.length) { await connection.rollback(); send(400,{error:'One or more participants are not members of your group.'}); return; }
          await connection.execute(`DELETE FROM bracket_members WHERE bracket_id=? AND user_id NOT IN (${participants.map(()=>'?').join(',')})`,[id,...participants]);
          for (const userId of participants) await connection.execute("INSERT IGNORE INTO bracket_members (bracket_id,group_id,user_id,finale_participant,non_finale_participant,invitation_status) VALUES (?,?,?,TRUE,TRUE,'pending')",[id,groupId,userId]);
          const entries=[];
          for (let i=0;i<titles.length;i++) {
            const details = songDetails?.[i];
            const songArtist = details?.artist?.trim() || String(input.artist).trim();
            const previousSongId=existingSongIds.get(Number(details?.bracketSongId));
            let songs=previousSongId?[{song_id:previousSongId}]:(await connection.execute('SELECT song_id FROM songs WHERE artist=? AND title=? LIMIT 1',[songArtist,titles[i]]))[0];
            const metadata = details ? [details.album?.trim() || null, details.year ?? null, details.category?.trim() || null, details.youtubeUrl?.trim() || null, details.spotifyUrl?.trim() || null, details.albumCoverUrl?.trim() || null] : [null,null,null,null,null,null];
            if (!songs.length) {
              const [res]=await connection.execute('INSERT INTO songs (artist,title,album,year,category,youtube_url,spotify_url,album_cover_url) VALUES (?,?,?,?,?,?,?,?)',[songArtist,titles[i],...metadata]); songs=[{song_id:res.insertId}];
            } else if (details) {
              songs[0].song_id=await isolateBracketSong(connection,id,songs[0].song_id);
              await connection.execute('UPDATE songs SET album=COALESCE(?,album),year=COALESCE(?,year),category=COALESCE(?,category),youtube_url=COALESCE(?,youtube_url),spotify_url=COALESCE(?,spotify_url),album_cover_url=COALESCE(?,album_cover_url),artist=COALESCE(?,artist) WHERE song_id=?',[...metadata,details.artist?.trim()||null,songs[0].song_id]);
            }
            const region=Math.floor(i/16)+1, seed=seeds[i];
            const [res]=await connection.execute('INSERT INTO bracket_songs (bracket_id,region_number,song_id,seed_number,bracket_album_id,assigned_seed,position) VALUES (?,?,?,?,?,?,?)',[id,region,songs[0].song_id,seed,details?.albumId??null,seedingSize?details?.assignedSeed??null:null,i+1]); entries.push(Number(res.insertId));
            await saveMedley(connection,id,res.insertId,details?.medleyTracks === undefined ? existingMedleys.get(Number(details?.bracketSongId)) : details.medleyTracks);
          }
          const [[randomSettings]]=await connection.execute('SELECT randomization_mode AS mode,finale_at AS finaleAt,finale_start_round AS finaleStartRound FROM brackets WHERE bracket_id=?',[id]);
          const rankByEntry=new Map(entries.map((entry,i)=>[entry,songDetails?.[i]?.assignedSeed]));
          const tournamentEntries=seedingSize ? seededOrder(entries,entry=>rankByEntry.get(entry),randomSettings.mode!=='none') : randomSettings.mode==='none'?entries:shuffled(entries);
          const roundCount=Math.log2(count), roundIds=[], roundMatchups=[];
          for(let r=0;r<roundCount;r++) {
            const label=count/(2**r), name=label===2?'Championship':label===4?'Final Four':label===8?'Elite 8':label===16?'Sweet 16':`Round of ${label}`;
            const [round]=await connection.execute('INSERT INTO bracket_rounds (bracket_id,round_number,name) VALUES (?,?,?)',[id,r+1,name]); roundIds.push(Number(round.insertId));
            const matchups=[];
            const size=count/(2**(r+1));
            for(let m=0;m<size;m++) {
              const a=r===0?tournamentEntries[m*2]:roundMatchups[r-1][m*2].anchor;
              const b=r===0?tournamentEntries[m*2+1]:roundMatchups[r-1][m*2+1].anchor;
              matchups.push({a,b,anchor:a});
            }
            roundMatchups.push(matchups);
          }
          let current=new Date(input.startAt), weekNo=0, matchIdsByRound=[];
          for(let r=0;r<roundCount;r++) {
            const ids=[];
            for(let offset=0;offset<roundMatchups[r].length;offset+=sessionSize) {
              const opens=duration===null&&weekNo>0?null:new Date(current), closes=duration===null?null:new Date(current.getTime()+duration*60000); weekNo++;
              const [w]=await connection.execute('INSERT INTO bracket_weeks (bracket_id,round_id,week_number,opens_at,closes_at) VALUES (?,?,?,?,?)',[id,roundIds[r],weekNo,opens,closes]);
              for(let j=offset;j<Math.min(offset+sessionSize,roundMatchups[r].length);j++) {
                const [m]=await connection.execute('INSERT INTO matchups (bracket_id,week_id,matchup_number,song_a_entry_id,song_b_entry_id) VALUES (?,?,?,?,?)',[id,w.insertId,j+1,roundMatchups[r][j].a,roundMatchups[r][j].b]); ids.push(Number(m.insertId));
              }
              current=closes;
            }
            matchIdsByRound.push(ids);
          }
          for(let r=0;r<roundCount-1;r++) for(let i=0;i<matchIdsByRound[r].length;i++) await connection.execute('UPDATE matchups SET next_matchup_id=?,next_slot=? WHERE matchup_id=?',[matchIdsByRound[r+1][Math.floor(i/2)],i%2===0?'A':'B',matchIdsByRound[r][i]]);
          if(randomSettings.mode!=='none') await connection.execute('UPDATE bracket_rounds SET randomized_at=NOW(6) WHERE bracket_id=? AND round_number=1',[id]);
          if (!restartSeededSchedule) await applySubmittedSessionSchedule(connection,id,groupId,input.sessionSchedule,{allowCompleted:authenticatedUser.user_role==='super'});
              await saveSessionPlaylists(connection,id,sessionPlaylists);
          await saveBracketRoles(connection,id,participants,input.participantRoles,authenticatedUser.user_role==='super');
              await connection.commit(); const invitations=await sendInvitations(pool,id); send(isUpdate?200:201,{bracketId:id,saved:true,invitations}); return;
        } catch(error) { await connection.rollback(); throw error; } finally { connection.release(); }
      }
      if (request.method==='DELETE' && /^\/api\/admin\/brackets\/\d+$/.test(url.pathname)) {
        const id=Number(url.pathname.split('/').at(-1));
        const connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const [rows]=await connection.execute('SELECT bracket_id FROM brackets WHERE bracket_id=? AND group_id=? FOR UPDATE',[id,groupId]);
          if (!rows.length) { await connection.rollback(); send(404,{error:'Bracket not found.'}); return; }
          // Capture only this bracket's catalog songs, locking them before unlinking.
          const [ownedSongs]=await connection.execute('SELECT s.song_id FROM songs s JOIN bracket_songs bs ON bs.song_id=s.song_id WHERE bs.bracket_id=? ORDER BY s.song_id FOR UPDATE',[id]);
          // Remove dependent records inside the same transaction as the bracket.
          await connection.execute('DELETE FROM votes WHERE bracket_id=?',[id]);
          await connection.execute('DELETE FROM bracket_finale_sessions WHERE bracket_id=?',[id]);
          await connection.execute('UPDATE matchups SET next_matchup_id=NULL,next_slot=NULL WHERE bracket_id=?',[id]);
          for(const table of ['matchups','bracket_playlists','bracket_weeks','bracket_rounds','bracket_songs','bracket_albums','bracket_members']) await connection.execute(`DELETE FROM ${table} WHERE bracket_id=?`,[id]);
          for(const song of ownedSongs) await connection.execute('DELETE FROM songs WHERE song_id=? AND NOT EXISTS (SELECT 1 FROM bracket_songs bs WHERE bs.song_id=songs.song_id)',[song.song_id]);
          await connection.execute('DELETE FROM brackets WHERE bracket_id=?',[id]); await connection.commit(); send(200,{deleted:true}); return;
        } catch(error) { await connection.rollback(); throw error; } finally { connection.release(); }
      }
    } catch(error) {
      if(error.status) { send(error.status,{error:error.message}); return; }
      console.error('Bracket management failed:',request.method,url.pathname,error.code??'',error.message);
      const action=request.method==='GET'?'load bracket settings':'save bracket changes';
      send(500,{error:`Could not ${action}. Check the API log and database schema.`});
      return;
    }
    send(404,{error:'Bracket management route not found.'}); return;
  }

  if (request.method === 'GET' && url.pathname === '/api/my/brackets') {
    try {
      const [brackets] = await pool.execute(
        `SELECT b.bracket_id AS bracketId,b.title,b.artist,CASE WHEN bm.invitation_status='accepted' THEN b.logo_url ELSE NULL END AS logoUrl,b.start_at AS startAt,bm.invitation_status AS invitationStatus,bm.bracket_role,
                CASE WHEN b.start_at > NOW() THEN 'upcoming' ELSE 'active' END AS navigationStatus
         FROM brackets b
         JOIN bracket_members bm ON bm.bracket_id=b.bracket_id
         WHERE bm.user_id=?
           AND (bm.non_finale_participant=TRUE OR bm.finale_participant=TRUE)
           AND b.status NOT IN ('draft','complete') AND b.completed_at IS NULL
           AND (bm.invitation_status<>'declined' OR b.start_at>NOW())
           AND (${effectiveBracketStatus}='active' OR b.start_at>NOW() OR bm.invitation_status='pending')
         ORDER BY b.start_at DESC,b.created_at DESC`,[authenticatedUser.userId]);
      const [[history]]=await pool.execute(`SELECT EXISTS (
        SELECT 1 FROM bracket_members bm JOIN brackets b ON b.bracket_id=bm.bracket_id AND b.group_id=bm.group_id
        WHERE bm.user_id=? AND bm.invitation_status='accepted'
          AND (bm.non_finale_participant=TRUE OR bm.finale_participant=TRUE)
          AND (b.status='complete' OR b.completed_at IS NOT NULL)
      ) AS hasBracketHistory`,[authenticatedUser.userId]);
      send(200,{brackets,hasBracketHistory:!!Number(history.hasBracketHistory)});
    } catch(error) {
      console.error('Bracket navigation request failed:',error.message);
      send(500,{error:'Could not load your brackets.'});
    }
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/brackets') {
    try {
      const [users] = await pool.execute('SELECT group_id AS groupId FROM users WHERE user_id=?',[authenticatedUser.userId]);
      const groupId = Number(users[0]?.groupId);
      const requestedGroupId = Number(url.searchParams.get('groupId') || groupId);
      if (!groupId || requestedGroupId !== groupId) { send(403,{error:'This bracket group is not available to your account.'}); return; }
      const [brackets] = await pool.execute(
        `SELECT b.bracket_id AS bracketId,b.title,b.artist,b.logo_url AS logoUrl,b.logo_attribution AS logoAttribution,b.bracket_year AS bracketYear,${effectiveBracketStatus} AS status,
                f.name AS groupName,
                (SELECT COUNT(*) FROM bracket_songs bs WHERE bs.bracket_id=b.bracket_id) AS songCount,
                (SELECT COUNT(*) FROM bracket_rounds r WHERE r.bracket_id=b.bracket_id) AS roundCount
         FROM brackets b JOIN user_groups f ON f.group_id=b.group_id
         WHERE b.group_id=? AND (?='super' OR (b.status<>'draft' AND EXISTS (SELECT 1 FROM bracket_members bm WHERE bm.bracket_id=b.bracket_id AND bm.user_id=? AND bm.invitation_status='accepted'))) ORDER BY b.created_at DESC,b.bracket_id DESC`,[groupId,authenticatedUser.user_role,authenticatedUser.userId]);
      send(200,{brackets});
    } catch(error) {
      console.error('Bracket list request failed:',error.message);
      send(500,{error:'Could not load bracket history from MySQL.'});
    }
    return;
  }

  const voteMatch = url.pathname.match(/^\/api\/matchups\/(\d+)\/votes$/);
  if (request.method === 'POST' && voteMatch) {
    const matchupId = Number(voteMatch[1]);
    if (!Number.isSafeInteger(matchupId) || matchupId < 1) {
      send(400, { error: 'Matchup ID must be a positive integer.' });
      return;
    }

    let input;
    try {
      input = parseVoteInput(await readJson(request));
    } catch (error) {
      send(error.status || 400, { error: error.message });
      return;
    }
    if (input.error) {
      send(400, { error: input.error });
      return;
    }
    if (input.value.userId !== authenticatedUser.userId) {
      send(403, { error: 'You can only submit your own vote.' });
      return;
    }

    await finalizeClosedWeeks();

    let connection;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [matchupRows] = await connection.execute(
        `SELECT m.matchup_id AS matchupId, m.bracket_id AS bracketId,
                m.song_a_entry_id AS songAEntryId, m.song_b_entry_id AS songBEntryId,
                ${effectiveBracketStatus} AS bracketStatus, f.group_id AS groupId,
                fs.status AS finaleModeStatus,b.paused_at AS pausedAt,r.round_number AS roundNumber,b.finale_start_round AS finaleStartRound,${awaitingFinaleSql('b')} AS awaitingFinale,${readyRoundSql('b','r')} AS roundReady,
                (w.opens_at <= NOW(6) AND (w.closes_at IS NULL OR w.closes_at > NOW(6)) AND ${priorSessionsReadySql('b','w')}) AS votingOpen
         FROM matchups m
         JOIN brackets b ON b.bracket_id = m.bracket_id
         JOIN user_groups f ON f.group_id = b.group_id
         JOIN bracket_weeks w ON w.week_id = m.week_id AND w.bracket_id = m.bracket_id
         JOIN bracket_rounds r ON r.bracket_id=m.bracket_id AND r.round_id=w.round_id
         LEFT JOIN bracket_finale_sessions fs ON fs.bracket_id=b.bracket_id
         WHERE m.matchup_id = ?
         FOR UPDATE`,
        [matchupId]
      );
      if (matchupRows.length === 0) {
        await connection.rollback();
        send(404, { error: 'Matchup not found.' });
        return;
      }
      const matchup = matchupRows[0];
      if(matchup.awaitingFinale || (matchup.finaleStartRound!=null && Number(matchup.roundNumber)>=Number(matchup.finaleStartRound))) {await connection.rollback();send(409,{error:'Online voting has ended for these rounds. We’ll see you at the finale! The admin will record in-person votes.'});return;}
      if(!matchup.roundReady) {await connection.rollback();send(409,{error:'Voting opens after every winner in the previous round is known and this round has been randomized.'});return;}
      if (matchup.pausedAt) { await connection.rollback(); send(409,{error:'This bracket is on hold. Voting will resume when the admin resumes the bracket.'}); return; }
      if (matchup.finaleModeStatus != null) {
        await connection.rollback();
        send(409, { error: 'Online voting is disabled in Finale Mode. Votes are counted in person and recorded by the admin.' });
        return;
      }
      if (Number(input.value.selectedEntryId) !== Number(matchup.songAEntryId)
          && Number(input.value.selectedEntryId) !== Number(matchup.songBEntryId)) {
        await connection.rollback();
        send(400, { error: 'selectedEntryId must identify one of this matchup’s songs.' });
        return;
      }

      const [members] = await connection.execute(
        'SELECT 1 FROM bracket_members WHERE bracket_id = ? AND user_id = ? AND non_finale_participant = TRUE AND invitation_status=\'accepted\'',
        [matchup.bracketId, authenticatedUser.userId]
      );
      if (members.length === 0) {
        await connection.rollback();
        send(403, { error: 'This user is not a member of the bracket group.' });
        return;
      }
      if (matchup.bracketStatus !== 'active' || !Boolean(matchup.votingOpen)) {
        await connection.rollback();
        send(409, { error: 'Voting is closed for this matchup.' });
        return;
      }

      const [result] = await connection.execute(
        `INSERT INTO votes (bracket_id, matchup_id, user_id, selected_entry_id, comment, submitted_at, admin_recorded)
         VALUES (?, ?, ?, ?, ?, NOW(6), FALSE)
         ON DUPLICATE KEY UPDATE
           submitted_at = CASE WHEN admin_recorded OR submitted_at IS NULL OR selected_entry_id <> VALUES(selected_entry_id)
                               THEN VALUES(submitted_at) ELSE submitted_at END,
           selected_entry_id = VALUES(selected_entry_id),
           comment = VALUES(comment),
           admin_recorded = FALSE`,
        [matchup.bracketId, matchupId, authenticatedUser.userId, input.value.selectedEntryId, input.value.comment]
      );
      await connection.commit();
      send(200, { matchupId, userId: authenticatedUser.userId, selectedEntryId: input.value.selectedEntryId, saved: true, changed: result.affectedRows === 2 });
    } catch (error) {
      if (connection) await connection.rollback();
      console.error('Vote submission failed:', error.message);
      send(500, { error: 'Could not save this vote. Check the server log and database setup.' });
    } finally {
      connection?.release();
    }
    return;
  }

  const votingBracketMatch = url.pathname.match(/^\/api\/brackets\/(\d+)\/voting$/);
  if (request.method === 'GET' && votingBracketMatch) {
    const bracketId = Number(votingBracketMatch[1]);
    try {
      await finalizeClosedWeeks();
      const [bracketRows] = await pool.execute(
        `SELECT b.bracket_id AS bracketId,b.title,b.artist,b.logo_url AS logoUrl,b.logo_attribution AS logoAttribution,b.bracket_year AS bracketYear,b.tiebreaker_option AS tiebreakerOption,b.session_duration_minutes AS sessionDurationMinutes,
                b.start_at AS startAt,(b.start_at > NOW() AND b.status <> 'complete' AND b.completed_at IS NULL) AS isUpcoming,
                ${effectiveBracketStatus} AS status,b.paused_at AS pausedAt,b.show_full_first_round AS showFullFirstRound,b.automatic_emails_disabled AS automaticEmailsDisabled,b.anonymous,b.seeding_size AS seedingSize,b.randomization_mode AS randomizationMode,DATE_FORMAT(b.finale_at,'%Y-%m-%d') AS finaleAt,b.finale_start_round AS finaleStartRound,${awaitingFinaleSql('b')} AS awaitingFinale,
                (SELECT status FROM bracket_finale_sessions WHERE bracket_id=b.bracket_id) AS finaleStatus,
                (SELECT start_round_number FROM bracket_finale_sessions WHERE bracket_id=b.bracket_id) AS finaleSessionStartRound,
                (SELECT COUNT(*) FROM bracket_songs bs WHERE bs.bracket_id=b.bracket_id) AS songCount,
                (SELECT COUNT(DISTINCT CAST(LOWER(NULLIF(TRIM(s.artist),'')) AS BINARY))>1
                 FROM bracket_songs bs JOIN songs s ON s.song_id=bs.song_id WHERE bs.bracket_id=b.bracket_id) AS hasMultipleArtists
         FROM brackets b WHERE b.bracket_id=?`, [bracketId]);
      if (!bracketRows.length) { send(404, { error: 'Bracket not found.' }); return; }

      if (!bracketAccess?.canManage) {
        const [members] = await pool.execute(
          'SELECT 1 FROM bracket_members WHERE bracket_id=? AND user_id=? AND (non_finale_participant=TRUE OR finale_participant=TRUE) AND invitation_status=\'accepted\'',
          [bracketId, authenticatedUser.userId]);
        if (!members.length) { send(403, { error: 'You are not a participant in this bracket.' }); return; }
      }

      if (bracketRows[0].isUpcoming) {
        const invitationStatuses = bracketAccess?.canManage
          ? (await listBracketInvitations(pool,bracketId)).map(({userId,displayName,status})=>({userId,displayName,status}))
          : undefined;
        send(200, { invitationStatuses, bracket: bracketRows[0], isUpcoming: true, weeks: [], playlists: (await getSessionPlaylists(pool,bracketId)).filter(playlist=>playlist.weekNumber===null),
          finaleModeActive: false, awaitingFinale: false, canViewBallots: false,
          currentWeekNumber: null, canChat:!!Number(bracketAccess?.isParticipant), canManage:!!bracketAccess?.canManage, isCommissioner:!!Number(bracketAccess?.isCommissioner), ballotEditingRound: null });
        return;
      }

      const [votingMembers]=await pool.execute(
        'SELECT 1 FROM bracket_members WHERE bracket_id=? AND user_id=? AND non_finale_participant=TRUE AND invitation_status=\'accepted\'',
        [bracketId,authenticatedUser.userId]);
      const canParticipateOnline=votingMembers.length>0;

      bracketRows[0].finaleStartRound ??= bracketRows[0].finaleSessionStartRound;
      const finaleModeActive = ['active','paused'].includes(bracketRows[0].finaleStatus);
      const awaitingFinale=!!bracketRows[0].awaitingFinale;
      const revealAllSongs=finaleModeActive || awaitingFinale || bracketRows[0].status==='complete';
      const [rows] = await pool.execute(
        `SELECT w.week_number AS weekNumber,w.opens_at AS opensAt,w.closes_at AS closesAt,
                (w.opens_at<=COALESCE(b.paused_at,NOW(6)) AND (w.closes_at IS NULL OR w.closes_at>COALESCE(b.paused_at,NOW(6))) AND ${priorSessionsReadySql('b','w')}) AS isCurrent,
                ${readyRoundSql('b','r')} AS isReady,
                (b.randomization_mode='each_round' AND r.round_number>1 AND r.randomized_at IS NULL) AS isDrawPending,
                (feederA.matchup_id IS NOT NULL AND feederA.winner_entry_id IS NULL) AS songAPending,
                (feederB.matchup_id IS NOT NULL AND feederB.winner_entry_id IS NULL) AS songBPending,
                (w.closes_at<=COALESCE(b.paused_at,NOW(6))) AS isClosed,
                (w.opens_at IS NULL OR w.opens_at>COALESCE(b.paused_at,NOW(6)) OR NOT ${priorSessionsReadySql('b','w')}) AS isUpcoming,
                r.round_number AS roundNumber,r.name AS roundName,
                m.matchup_id AS matchupId,m.matchup_number AS matchupNumber,m.next_matchup_id AS nextMatchupId,
                a.bracket_song_id AS songAEntryId,CASE WHEN b.seeding_size IS NOT NULL THEN a.assigned_seed ELSE a.seed_number END AS songASeed,sa.title AS songATitle,sa.artist AS songAArtist,a.medley_tracks AS songAMedleyTracks,
                COALESCE(albumA.title,sa.album) AS songAAlbum,sa.category AS songACategory,CASE WHEN albumA.bracket_album_id IS NOT NULL THEN albumA.year ELSE sa.year END AS songAYear,sa.youtube_url AS songAYoutubeUrl,sa.spotify_url AS songASpotifyUrl,CASE WHEN albumA.bracket_album_id IS NOT NULL THEN albumA.album_cover_url ELSE sa.album_cover_url END AS songAAlbumCoverUrl,
                c.bracket_song_id AS songBEntryId,CASE WHEN b.seeding_size IS NOT NULL THEN c.assigned_seed ELSE c.seed_number END AS songBSeed,sb.title AS songBTitle,sb.artist AS songBArtist,c.medley_tracks AS songBMedleyTracks,
                COALESCE(albumB.title,sb.album) AS songBAlbum,sb.category AS songBCategory,CASE WHEN albumB.bracket_album_id IS NOT NULL THEN albumB.year ELSE sb.year END AS songBYear,sb.youtube_url AS songBYoutubeUrl,sb.spotify_url AS songBSpotifyUrl,CASE WHEN albumB.bracket_album_id IS NOT NULL THEN albumB.album_cover_url ELSE sb.album_cover_url END AS songBAlbumCoverUrl,
                m.winner_entry_id AS winnerEntryId,m.random_tiebreaker_vote_entry_id AS randomTiebreakerVoteEntryId,m.admin_tiebreaker_entry_id AS adminTieBreakEntryId,m.tiebreaker_override AS tieOverride,m.decided_tiebreaker AS tieBreakMethod,b.tiebreaker_option AS defaultTiePolicy,reported.votes_a AS reportedVoteCountA,reported.votes_b AS reportedVoteCountB,sw.title AS winnerTitle,
                ownVote.selected_entry_id AS selectedEntryId,ownVote.comment
         FROM bracket_weeks w
         JOIN brackets b ON b.bracket_id=w.bracket_id
         JOIN bracket_rounds r ON r.bracket_id=w.bracket_id AND r.round_id=w.round_id
         JOIN matchups m ON m.bracket_id=w.bracket_id AND m.week_id=w.week_id
         LEFT JOIN matchup_reported_totals reported ON reported.bracket_id=m.bracket_id AND reported.matchup_id=m.matchup_id
         JOIN bracket_songs a ON a.bracket_id=m.bracket_id AND a.bracket_song_id=m.song_a_entry_id
         JOIN songs sa ON sa.song_id=a.song_id
         LEFT JOIN bracket_albums albumA ON albumA.bracket_id=a.bracket_id AND albumA.bracket_album_id=a.bracket_album_id
         JOIN bracket_songs c ON c.bracket_id=m.bracket_id AND c.bracket_song_id=m.song_b_entry_id
         JOIN songs sb ON sb.song_id=c.song_id
         LEFT JOIN bracket_albums albumB ON albumB.bracket_id=c.bracket_id AND albumB.bracket_album_id=c.bracket_album_id
         LEFT JOIN matchups feederA ON feederA.bracket_id=m.bracket_id AND feederA.next_matchup_id=m.matchup_id AND feederA.next_slot='A'
         LEFT JOIN matchups feederB ON feederB.bracket_id=m.bracket_id AND feederB.next_matchup_id=m.matchup_id AND feederB.next_slot='B'
         LEFT JOIN bracket_songs winning ON winning.bracket_id=m.bracket_id AND winning.bracket_song_id=m.winner_entry_id
         LEFT JOIN songs sw ON sw.song_id=winning.song_id
         LEFT JOIN votes ownVote ON ownVote.bracket_id=m.bracket_id AND ownVote.matchup_id=m.matchup_id
              AND ownVote.user_id=? AND ownVote.submitted_at IS NOT NULL
         WHERE w.bracket_id=?
         ORDER BY w.week_number,m.matchup_number`, [authenticatedUser.userId, bracketId]);

      const [ballotRows] = await pool.execute(
        `SELECT v.matchup_id AS matchupId,v.user_id AS userId,u.display_name AS displayName,v.selected_entry_id AS selectedEntryId,v.comment
         FROM votes v
         JOIN users u ON u.user_id=v.user_id
         JOIN matchups m ON m.bracket_id=v.bracket_id AND m.matchup_id=v.matchup_id
         JOIN bracket_weeks w ON w.bracket_id=m.bracket_id AND w.week_id=m.week_id
         JOIN brackets b ON b.bracket_id=w.bracket_id
         WHERE v.bracket_id=? AND v.submitted_at IS NOT NULL AND (w.closes_at<=COALESCE(b.paused_at,NOW(6)) OR m.winner_entry_id IS NOT NULL)
         ORDER BY v.matchup_id,u.display_name`, [bracketId]);
      const ballotsByMatchup = new Map();
      for (const ballot of ballotRows) {
        const ballots = ballotsByMatchup.get(Number(ballot.matchupId)) ?? [];
        ballots.push({ userId: Number(ballot.userId), displayName: ballot.displayName, selectedEntryId: Number(ballot.selectedEntryId), comment: ballot.comment?.trim() || null });
        ballotsByMatchup.set(Number(ballot.matchupId), ballots);
      }

      const songColors = await loadBracketSongColors(pool,await loadBracketSongRoster(pool,bracketId));
      const revealedEntries=new Set(rows.filter(row=>Number(row.roundNumber)===1&&(revealAllSongs||!row.isUpcoming)).flatMap(row=>[Number(row.songAEntryId),Number(row.songBEntryId)]));
      const weeksByNumber = new Map();
      const slotsByRound = new Map();
      for (const row of rows) {
        const weekNumber = Number(row.weekNumber);
        if (!weeksByNumber.has(weekNumber)) {
          weeksByNumber.set(weekNumber, {
            weekNumber,
            roundNumber: Number(row.roundNumber),
            roundName: row.roundName,
            opensAt: row.opensAt,
            closesAt: row.closesAt,
            isCurrent: Boolean(row.isCurrent),
            isReady: Boolean(row.isReady),
            isClosed: Boolean(row.isClosed),
            isUpcoming: Boolean(row.isUpcoming),
            matchups: []
          });
        }
        const roundNumber = Number(row.roundNumber);
        const firstSlot = (slotsByRound.get(roundNumber) ?? 0) + 1;
        slotsByRound.set(roundNumber, firstSlot + 1);
        const shortRound = row.roundName.replace(/^Round of (\d+)$/, 'R$1')
          .replace(/^Sweet 16$/, 'S16').replace(/^Elite 8$/, 'E8')
          .replace(/^Final (?:Four|4)$/, 'F4').replace(/^Championship$/, 'Final');
        const songAPending = !!row.isDrawPending || !!row.songAPending;
        const songBPending = !!row.isDrawPending || !!row.songBPending;
        weeksByNumber.get(weekNumber).matchups.push(memberMatchupView({
          matchupId: Number(row.matchupId),
          matchupNumber: Number(row.matchupNumber),
          nextMatchupId:row.nextMatchupId==null?null:Number(row.nextMatchupId),
          drawPending:!!row.isDrawPending,
          roundNumber: Number(row.roundNumber),
          reportedVoteCountA:row.reportedVoteCountA==null?null:Number(row.reportedVoteCountA),
          reportedVoteCountB:row.reportedVoteCountB==null?null:Number(row.reportedVoteCountB),
          bracketSongATitle: songAPending ? `${row.roundName} Song ${firstSlot}` : row.songATitle,
          bracketSongBTitle: songBPending ? `${row.roundName} Song ${firstSlot + 1}` : row.songBTitle,
          ...(songAPending ? { shortSongALabel: `${shortRound} Song ${firstSlot}` } : {}),
          ...(songBPending ? { shortSongBLabel: `${shortRound} Song ${firstSlot + 1}` } : {}),
          songA: { entryId: Number(row.songAEntryId), boxColor: songColors.get(Number(row.songAEntryId)) ?? null, title: row.songATitle, artist: row.songAArtist?.trim() || null, medleyTracks: row.songAMedleyTracks, album: row.songAAlbum, category: row.songACategory, year: row.songAYear, seed: Number(row.songASeed), youtubeUrl: row.songAYoutubeUrl, spotifyUrl: row.songASpotifyUrl, albumCoverUrl: row.songAAlbumCoverUrl },
          songB: { entryId: Number(row.songBEntryId), boxColor: songColors.get(Number(row.songBEntryId)) ?? null, title: row.songBTitle, artist: row.songBArtist?.trim() || null, medleyTracks: row.songBMedleyTracks, album: row.songBAlbum, category: row.songBCategory, year: row.songBYear, seed: Number(row.songBSeed), youtubeUrl: row.songBYoutubeUrl, spotifyUrl: row.songBSpotifyUrl, albumCoverUrl: row.songBAlbumCoverUrl },
          winnerEntryId: row.winnerEntryId === null ? null : Number(row.winnerEntryId),
          tieOverrideExplanation: matchupTieOverrideExplanation(row),
          tieExplanation: matchupTieExplanation(row, ballotsByMatchup.get(Number(row.matchupId)) ?? [], row.defaultTiePolicy,
            bracketRows[0].finaleSessionStartRound != null && Number(row.roundNumber) >= Number(bracketRows[0].finaleSessionStartRound)),
          randomTiebreakerVoteEntryId: row.winnerEntryId != null && row.randomTiebreakerVoteEntryId != null ? Number(row.randomTiebreakerVoteEntryId) : null,
          winnerTitle: row.winnerTitle,
          selectedEntryId: row.selectedEntryId === null ? null : Number(row.selectedEntryId),
          comment: row.comment,
          ballots: [...(ballotsByMatchup.get(Number(row.matchupId)) ?? []), ...(row.winnerEntryId != null && row.randomTiebreakerVoteEntryId != null ? [{ userId: null, displayName: row.tieBreakMethod === 'admin_pick' || (row.tieBreakMethod == null && row.adminTieBreakEntryId != null) ? 'Admin tiebreaker' : 'Tiebreaker vote', selectedEntryId: Number(row.randomTiebreakerVoteEntryId) }] : [])]
        },{isAdmin:!!bracketAccess?.canManage,roundNumber:Number(row.roundNumber),isUpcoming:revealAllSongs ? false : !!row.isUpcoming,showFullFirstRound:!!bracketRows[0].showFullFirstRound,revealedEntries,tieOverrideNamesSong:row.tieOverride==='song',songAPending,songBPending}));
      }
      const weeks = [...weeksByNumber.values()];
      if (bracketRows[0].finaleStatus != null) {
        for (const week of weeks) if (week.roundNumber >= Number(bracketRows[0].finaleSessionStartRound)) week.isClosed = week.matchups.length>0 && week.matchups.every(match=>match.winnerEntryId!=null);
      }
      if(bracketRows[0].finaleStartRound!=null) {
        for(const week of weeks) if(week.roundNumber>=Number(bracketRows[0].finaleStartRound)) {
          week.isCurrent=false;
          week.isUpcoming=!week.matchups.every(match=>match.winnerEntryId!=null);
          week.isClosed=week.matchups.length>0 && week.matchups.every(match=>match.winnerEntryId!=null);
        }
      }
      const canViewBallots=!bracketRows[0].anonymous || !!bracketAccess?.canManage;
      for(const week of weeks) week.matchups=week.matchups.map(match=>applyBallotPrivacy(match,!!bracketRows[0].anonymous,!!bracketAccess?.canManage,authenticatedUser.userId));
      const activeWeek = weeks.find(week => week.isCurrent);
      const assignedPlaylists=await getSessionPlaylists(pool,bracketId);
      const playlists=assignedPlaylists.filter(playlist=>playlist.weekNumber===null||weeks.some(week=>week.weekNumber===playlist.weekNumber && (!!bracketAccess?.canManage||week.isCurrent||week.isClosed||((finaleModeActive||awaitingFinale)&&week.roundNumber>=Number(bracketRows[0].finaleStartRound??bracketRows[0].finaleSessionStartRound??999)))));
      send(200, { playlists, canParticipateOnline, bracket: {...bracketRows[0],finaleStartRound:bracketRows[0].finaleStartRound??bracketRows[0].finaleSessionStartRound}, finaleModeActive, awaitingFinale, canViewBallots, currentWeekNumber: activeWeek?.weekNumber ?? null, weeks, canChat:!!Number(bracketAccess?.isParticipant), canManage:!!bracketAccess?.canManage, isCommissioner:!!Number(bracketAccess?.isCommissioner), ballotEditingRound:!!bracketAccess?.canManage ? await getBallotEditingRound(pool,bracketId) : null });
    } catch (error) {
      console.error('Weekly bracket request failed:', error.message);
      send(500, { error: 'Could not load current bracket matchups.' });
    }
    return;
  }

  const bracketMatch = url.pathname.match(/^\/api\/brackets\/(\d+)$/);
  const startFinaleMatch = url.pathname.match(/^\/api\/brackets\/(\d+)\/finale$/);
  const finaleVotesMatch = url.pathname.match(/^\/api\/brackets\/(\d+)\/finale\/votes$/);
  const finaleOptionsMatch = url.pathname.match(/^\/api\/brackets\/(\d+)\/finale-options$/);
  if (request.method === 'POST' && finaleVotesMatch) {
    if (!bracketAccess?.canManage) { send(403, { error: 'Only an admin can record finale ballots.' }); return; }
    const bracketId = Number(finaleVotesMatch[1]);
    let connection;
    try {
      const input = await readJson(request);
      const matchupId = Number(input.matchupId);
      const ballots = Array.isArray(input.ballots) ? input.ballots : [];
      const tieBreakEntryId = ['random','seed','seed_low'].includes(input.tieBreakEntryId) ? input.tieBreakEntryId : input.tieBreakEntryId == null ? null : Number(input.tieBreakEntryId);
      if (!Number.isSafeInteger(matchupId) || matchupId < 1 || !ballots.length) {
        send(400, { error: 'Choose a matchup and enter every finale participant’s vote.' }); return;
      }
      const submittedIds = ballots.map(ballot => Number(ballot.userId));
      const selections = ballots.map(ballot => Number(ballot.selectedEntryId));
      if (submittedIds.some(id => !Number.isSafeInteger(id) || id < 1)
          || selections.some(id => !Number.isSafeInteger(id) || id < 1)
          || new Set(submittedIds).size !== submittedIds.length) {
        send(400, { error: 'Every finale ballot needs one participant and one song.' }); return;
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      await authorizeBracket(connection,authenticatedUser.userId,bracketId,{manageOnly:true});
      const [sessions] = await connection.execute(
        "SELECT f.start_round_number AS startRoundNumber,f.status,b.paused_at AS pausedAt,(b.start_at<=NOW(6) AND b.status<>'draft') AS hasStarted FROM bracket_finale_sessions f JOIN brackets b ON b.bracket_id=f.bracket_id WHERE f.bracket_id=? FOR UPDATE",
        [bracketId]);
      if (!sessions.length || sessions[0].status !== 'active') {
        await connection.rollback(); send(409, { error: 'Finale Mode is not active for this bracket.' }); return;
      }
      if (!sessions[0].hasStarted) { await connection.rollback(); send(409,{error:'Voting opens at the scheduled bracket start time.'}); return; }
      if (sessions[0].pausedAt) { await connection.rollback(); send(409,{error:'This bracket is on hold. Resume it before recording votes.'}); return; }
      const [matchups] = await connection.execute(
        `SELECT m.matchup_id AS matchupId,m.song_a_entry_id AS songAEntryId,m.song_b_entry_id AS songBEntryId,
                m.winner_entry_id AS winnerEntryId,m.random_tiebreaker_vote_entry_id AS randomVote,m.decided_tiebreaker AS tieBreakMethod,m.next_matchup_id AS nextMatchupId,m.next_slot AS nextSlot,
                (SELECT CASE WHEN br.seeding_size IS NOT NULL THEN assigned_seed ELSE seed_number END FROM bracket_songs WHERE bracket_song_id=m.song_a_entry_id) AS songASeed,
                (SELECT CASE WHEN br.seeding_size IS NOT NULL THEN assigned_seed ELSE seed_number END FROM bracket_songs WHERE bracket_song_id=m.song_b_entry_id) AS songBSeed,
                r.round_number AS roundNumber,br.seeding_size AS seedingSize,
                ${readyRoundSql('br','r')} AS roundReady,
                (SELECT MAX(last_round.round_number) FROM bracket_rounds last_round WHERE last_round.bracket_id=m.bracket_id) AS finalRoundNumber
         FROM matchups m JOIN brackets br ON br.bracket_id=m.bracket_id JOIN bracket_weeks w ON w.bracket_id=m.bracket_id AND w.week_id=m.week_id
         JOIN bracket_rounds r ON r.bracket_id=w.bracket_id AND r.round_id=w.round_id
         WHERE m.bracket_id=? AND m.matchup_id=? FOR UPDATE`, [bracketId, matchupId]);
      if (!matchups.length) { await connection.rollback(); send(404, { error: 'Matchup not found.' }); return; }
      const matchup = matchups[0];
      if(!matchup.roundReady) {await connection.rollback();send(409,{error:'Finish the previous round before recording votes for this randomized round.'});return;}
      if (!roundAllowsBallotEditing(Number(matchup.roundNumber),await getBallotEditingRound(connection,bracketId))) { await connection.rollback(); send(409,{error:'Only the current round and the immediately previous round can be edited. Older rounds are locked.'}); return; }
      if (Number(matchup.roundNumber) < Number(sessions[0].startRoundNumber)) {
        await connection.rollback(); send(409, { error: 'This matchup is before the selected finale starting round.' }); return;
      }
      if (selections.some(id => id !== Number(matchup.songAEntryId) && id !== Number(matchup.songBEntryId))) {
        await connection.rollback(); send(400, { error: 'Each ballot must select one of this matchup’s songs.' }); return;
      }
      if (['seed','seed_low'].includes(tieBreakEntryId) && !matchup.seedingSize) {await connection.rollback();send(400,{error:'Select Use Seeds before choosing a seed tiebreaker.'});return;}
      if (tieBreakEntryId !== null && !['random','seed','seed_low'].includes(tieBreakEntryId) && tieBreakEntryId !== Number(matchup.songAEntryId) && tieBreakEntryId !== Number(matchup.songBEntryId)) {
        await connection.rollback(); send(400, { error: 'The tie-break song must be part of this matchup.' }); return;
      }

      const [participants] = await connection.execute(
        'SELECT user_id AS userId FROM bracket_members WHERE bracket_id=? AND finale_participant=TRUE AND invitation_status=\'accepted\' FOR UPDATE',
        [bracketId]);
      const expectedIds = participants.map(person => Number(person.userId));
      if (expectedIds.length !== submittedIds.length || expectedIds.some(id => !submittedIds.includes(id))) {
        await connection.rollback(); send(400, { error: 'A ballot has an invalid participant or song.' }); return;
      }

      for (let index = 0; index < ballots.length; index++) {
        await connection.execute(
          `INSERT INTO votes (bracket_id,matchup_id,user_id,selected_entry_id,submitted_at,admin_recorded)
           VALUES (?,?,?,?,NOW(6),TRUE)
           ON DUPLICATE KEY UPDATE selected_entry_id=VALUES(selected_entry_id),submitted_at=VALUES(submitted_at),admin_recorded=TRUE`,
          [bracketId, matchupId, submittedIds[index], selections[index]]);
      }

      const votesForA = selections.filter(id => id === Number(matchup.songAEntryId)).length;
      const votesForB = selections.filter(id => id === Number(matchup.songBEntryId)).length;
      const tied = votesForA === votesForB;
      // The finale dropdown supports a manual song choice or a recorded random draw.
      const resolution = correctedWinner({...matchup,inFinale:true},ballots.map(ballot=>({...ballot,selectedEntryId:Number(ballot.selectedEntryId)})),tieBreakEntryId);
      const winnerEntryId = resolution.winner;
      if (!winnerEntryId) {
        await connection.commit();
        send(200, { tied: true, winnerEntryId: null, voteCount: votesForA, participantCount: participants.length, allVotesRecorded: true });
        return;
      }

      if (matchup.nextMatchupId) {
        const [nextRows] = await connection.execute('SELECT winner_entry_id FROM matchups WHERE matchup_id=? FOR UPDATE', [matchup.nextMatchupId]);
        if (nextRows[0]?.winner_entry_id != null) {
          await connection.rollback(); send(409, { error: 'The next matchup already has a winner, so this ballot can no longer be changed.' }); return;
        }
      }
      const method = correctedTieMethod({...matchup,inFinale:true}, tieBreakEntryId, winnerEntryId, votesForA, votesForB);
      await connection.execute('UPDATE matchups SET winner_entry_id=?,random_tiebreaker_vote_entry_id=?,decided_tiebreaker=?,tiebreaker_override=?,admin_tiebreaker_entry_id=? WHERE bracket_id=? AND matchup_id=?',
        [winnerEntryId,resolution.randomVote,method,matchupTieOverride(tieBreakEntryId),typeof tieBreakEntryId==='number'?tieBreakEntryId:null,bracketId,matchupId]);
      if (matchup.nextMatchupId && matchup.nextSlot === 'A') {
        await connection.execute('UPDATE matchups SET song_a_entry_id=? WHERE bracket_id=? AND matchup_id=?', [winnerEntryId, bracketId, matchup.nextMatchupId]);
      } else if (matchup.nextMatchupId && matchup.nextSlot === 'B') {
        await connection.execute('UPDATE matchups SET song_b_entry_id=? WHERE bracket_id=? AND matchup_id=?', [winnerEntryId, bracketId, matchup.nextMatchupId]);
      } else if (Number(matchup.roundNumber) === Number(matchup.finalRoundNumber)) {
        await connection.execute("UPDATE brackets SET status='complete',completed_at=NOW(6) WHERE bracket_id=?", [bracketId]);
        await connection.execute("UPDATE bracket_finale_sessions SET status='complete',completed_at=NOW(6) WHERE bracket_id=?", [bracketId]);
      }
      await randomizeReadyRounds(connection,bracketId);
      await connection.commit();
      send(200, { tied: false, winnerEntryId, voteCount: Math.max(votesForA, votesForB) + (resolution.randomVote ? 1 : 0), participantCount: participants.length, allVotesRecorded: true });
    } catch (error) {
      if (connection) { try { await connection.rollback(); } catch { /* The transaction may already be closed. */ } }
      if (error.status) { send(error.status, { error: error.message }); return; }
      console.error('Saving finale ballots failed:', error.message);
      send(500, { error: 'Could not save finale ballots.' });
    } finally { connection?.release(); }
    return;
  }

  if (request.method === 'POST' && startFinaleMatch) {
    if (!bracketAccess?.canManage) { send(403, { error: 'Only an admin can enter finale mode.' }); return; }
    const bracketId = Number(startFinaleMatch[1]);
    try {
      const input = await readJson(request);
      const startRoundNumber = Number(input.startRoundNumber);
      const participantIds = Array.isArray(input.participantIds) ? [...new Set(input.participantIds.map(Number))] : [];
      if (!Number.isSafeInteger(startRoundNumber) || startRoundNumber < 1 || !participantIds.length || participantIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
        send(400, { error: 'Choose a starting round and at least one finale participant.' }); return;
      }

      const [[brackets], [users]] = await Promise.all([
        pool.execute('SELECT group_id AS groupId FROM brackets WHERE bracket_id=?', [bracketId]),
        pool.execute('SELECT group_id AS groupId FROM users WHERE user_id=?', [authenticatedUser.userId])
      ]);
      if (!brackets.length || Number(brackets[0].groupId) !== Number(users[0]?.groupId)) {
        send(404, { error: 'Bracket not found.' }); return;
      }
      const [rounds] = await pool.execute('SELECT round_id FROM bracket_rounds WHERE bracket_id=? AND round_number=?', [bracketId, startRoundNumber]);
      if (!rounds.length) { send(400, { error: 'The selected round does not exist in this bracket.' }); return; }
      const [members] = await pool.execute(
        `SELECT user_id FROM bracket_members WHERE bracket_id=? AND group_id=? AND invitation_status='accepted' AND user_id IN (${participantIds.map(() => '?').join(',')})`,
        [bracketId, brackets[0].groupId, ...participantIds]);
      if (members.length !== participantIds.length) { send(400, { error: 'Every finale participant must already belong to this bracket.' }); return; }

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [[timing]]=await connection.execute("SELECT (start_at<=NOW(6) AND status<>'draft') AS hasStarted FROM brackets WHERE bracket_id=? FOR UPDATE",[bracketId]);
        if (!timing?.hasStarted) throw Object.assign(new Error('Finale Mode cannot start before the scheduled bracket start time.'),{status:409});
        await connection.execute(
          `UPDATE bracket_members SET finale_participant=CASE WHEN user_id IN (${participantIds.map(() => '?').join(',')}) THEN TRUE ELSE FALSE END
           WHERE bracket_id=? AND group_id=?`,
          [...participantIds, bracketId, brackets[0].groupId]);
        await connection.execute(
          `INSERT INTO bracket_finale_sessions (bracket_id,started_by_user_id,start_round_number,status,started_at,completed_at)
           VALUES (?,?,?,'active',NOW(),NULL)
           ON DUPLICATE KEY UPDATE started_by_user_id=VALUES(started_by_user_id),start_round_number=VALUES(start_round_number),
             status='active',started_at=NOW(),completed_at=NULL`,
          [bracketId, authenticatedUser.userId, startRoundNumber]);
        await connection.commit();
        send(200, { started: true, bracketId, startRoundNumber, participantCount: participantIds.length });
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally { connection.release(); }
    } catch (error) {
      if (error.status) { send(error.status, { error: error.message }); return; }
      console.error('Starting finale mode failed:', error.message);
      send(500, { error: 'Could not start finale mode.' });
    }
    return;
  }

  if (request.method === 'GET' && finaleOptionsMatch) {
    const bracketId = Number(finaleOptionsMatch[1]);
    try {
      const [[brackets], [rounds], [participants], [sessions]] = await Promise.all([
        pool.execute('SELECT bracket_id FROM brackets WHERE bracket_id=?', [bracketId]),
        pool.execute('SELECT round_number AS roundNumber,name FROM bracket_rounds WHERE bracket_id=? ORDER BY round_number', [bracketId]),
        pool.execute(
          `SELECT bm.user_id AS userId,u.display_name AS displayName,
                  COUNT(v.vote_id) AS voteCount,bm.finale_participant AS selectedByDefault
           FROM bracket_members bm JOIN users u ON u.user_id=bm.user_id
           LEFT JOIN votes v ON v.bracket_id=bm.bracket_id AND v.user_id=bm.user_id AND v.submitted_at IS NOT NULL
           WHERE bm.bracket_id=? AND bm.invitation_status='accepted' GROUP BY bm.user_id,u.display_name,bm.finale_participant
           ORDER BY u.display_name`, [bracketId]),
        pool.execute('SELECT start_round_number AS startRoundNumber,status FROM bracket_finale_sessions WHERE bracket_id=?', [bracketId])
      ]);
      if (!brackets.length) { send(404, { error: 'Bracket not found.' }); return; }
      send(200, { rounds, participants, session: sessions[0] ?? null });
    } catch (error) {
      console.error('Finale options request failed:', error.message);
      send(500, { error: 'Could not load finale options.' });
    }
    return;
  }

  if (request.method !== 'GET' || !bracketMatch) {
    send(404, { error: 'API route not found.' });
    return;
  }

  const bracketId = Number(bracketMatch[1]);
  try {
    const [bracketRows] = await pool.execute(
      `SELECT b.bracket_id AS bracketId, b.title, b.artist,b.logo_url AS logoUrl,b.logo_attribution AS logoAttribution,b.tiebreaker_option AS tiebreakerOption,
              b.bracket_year AS bracketYear, ${effectiveBracketStatus} AS status,b.automatic_emails_disabled AS automaticEmailsDisabled,b.anonymous,b.seeding_size AS seedingSize,b.randomization_mode AS randomizationMode,DATE_FORMAT(b.finale_at,'%Y-%m-%d') AS finaleAt,b.finale_start_round AS finaleStartRound,
              f.name AS groupName,
              (SELECT COUNT(*) FROM bracket_songs bs WHERE bs.bracket_id = b.bracket_id) AS songCount
       FROM brackets b
       JOIN user_groups f ON f.group_id = b.group_id
       WHERE b.bracket_id = ?`,
      [bracketId]
    );
    if (bracketRows.length === 0) {
      send(404, { error: 'Bracket not found.' });
      return;
    }

    // Members use the voting endpoint for unfinished brackets, where song reveals are enforced.
    if (!bracketAccess?.canManage && bracketRows[0].status !== 'complete') {
      send(200,{bracket:bracketRows[0],songs:[],rounds:[],playlists:[],participants:[],champion:null,finaleSession:null,canChat:!!Number(bracketAccess?.isParticipant), canManage:!!bracketAccess?.canManage, isCommissioner:!!Number(bracketAccess?.isCommissioner), ballotEditingRound:null});
      return;
    }
    const [roundRows] = await pool.execute(
      `SELECT r.round_id AS roundId, r.round_number AS roundNumber, r.name AS roundName,
              w.week_number AS weekNumber, m.matchup_id AS matchupId,m.next_matchup_id AS nextMatchupId,
              m.matchup_number AS matchupNumber,
              a.bracket_song_id AS songAEntryId, a.region_number AS songARegion,
              CASE WHEN historyBracket.seeding_size IS NOT NULL THEN a.assigned_seed ELSE a.seed_number END AS songASeed, sa.title AS songATitle, sa.artist AS songAArtist,a.medley_tracks AS songAMedleyTracks,
              COALESCE(albumA.title,sa.album) AS songAAlbum,sa.category AS songACategory,CASE WHEN albumA.bracket_album_id IS NOT NULL THEN albumA.year ELSE sa.year END AS songAYear,sa.youtube_url AS songAYoutubeUrl,sa.spotify_url AS songASpotifyUrl,CASE WHEN albumA.bracket_album_id IS NOT NULL THEN albumA.album_cover_url ELSE sa.album_cover_url END AS songAAlbumCoverUrl,
              b.bracket_song_id AS songBEntryId, b.region_number AS songBRegion,
              CASE WHEN historyBracket.seeding_size IS NOT NULL THEN b.assigned_seed ELSE b.seed_number END AS songBSeed, sb.title AS songBTitle, sb.artist AS songBArtist,b.medley_tracks AS songBMedleyTracks,
              COALESCE(albumB.title,sb.album) AS songBAlbum,sb.category AS songBCategory,CASE WHEN albumB.bracket_album_id IS NOT NULL THEN albumB.year ELSE sb.year END AS songBYear,sb.youtube_url AS songBYoutubeUrl,sb.spotify_url AS songBSpotifyUrl,CASE WHEN albumB.bracket_album_id IS NOT NULL THEN albumB.album_cover_url ELSE sb.album_cover_url END AS songBAlbumCoverUrl,
              m.winner_entry_id AS winnerEntryId,m.random_tiebreaker_vote_entry_id AS randomTiebreakerVoteEntryId,m.admin_tiebreaker_entry_id AS adminTieBreakEntryId,m.tiebreaker_override AS tieOverride,m.decided_tiebreaker AS tieBreakMethod,historyBracket.tiebreaker_option AS defaultTiePolicy,reported.votes_a AS reportedVoteCountA,reported.votes_b AS reportedVoteCountB,
              sw.title AS winnerTitle,COALESCE(winningAlbum.title,sw.album) AS winnerAlbum,CASE WHEN winningAlbum.bracket_album_id IS NOT NULL THEN winningAlbum.album_cover_url ELSE sw.album_cover_url END AS winnerAlbumCoverUrl,
              CASE WHEN winningAlbum.bracket_album_id IS NOT NULL THEN winningAlbum.year ELSE sw.year END AS winnerYear
       FROM bracket_rounds r
       JOIN brackets historyBracket ON historyBracket.bracket_id=r.bracket_id
       LEFT JOIN bracket_weeks w
         ON w.bracket_id = r.bracket_id AND w.round_id = r.round_id
       LEFT JOIN matchups m ON m.bracket_id = r.bracket_id AND m.week_id = w.week_id
       LEFT JOIN matchup_reported_totals reported ON reported.bracket_id=m.bracket_id AND reported.matchup_id=m.matchup_id
       LEFT JOIN matchups feeder_a ON feeder_a.bracket_id=m.bracket_id AND feeder_a.next_matchup_id=m.matchup_id AND feeder_a.next_slot='A'
       LEFT JOIN matchups feeder_b ON feeder_b.bracket_id=m.bracket_id AND feeder_b.next_matchup_id=m.matchup_id AND feeder_b.next_slot='B'
       LEFT JOIN bracket_songs a ON a.bracket_id = m.bracket_id
         AND a.bracket_song_id = CASE WHEN historyBracket.status<>'complete' AND historyBracket.completed_at IS NULL AND NOT ${readyRoundSql('historyBracket','r')} THEN NULL WHEN feeder_a.matchup_id IS NOT NULL AND feeder_a.winner_entry_id IS NULL THEN NULL ELSE m.song_a_entry_id END
       LEFT JOIN songs sa ON sa.song_id = a.song_id
       LEFT JOIN bracket_albums albumA ON albumA.bracket_id=a.bracket_id AND albumA.bracket_album_id=a.bracket_album_id
       LEFT JOIN bracket_songs b ON b.bracket_id = m.bracket_id
         AND b.bracket_song_id = CASE WHEN historyBracket.status<>'complete' AND historyBracket.completed_at IS NULL AND NOT ${readyRoundSql('historyBracket','r')} THEN NULL WHEN feeder_b.matchup_id IS NOT NULL AND feeder_b.winner_entry_id IS NULL THEN NULL ELSE m.song_b_entry_id END
       LEFT JOIN songs sb ON sb.song_id = b.song_id
       LEFT JOIN bracket_albums albumB ON albumB.bracket_id=b.bracket_id AND albumB.bracket_album_id=b.bracket_album_id
       LEFT JOIN bracket_songs winning_entry
         ON winning_entry.bracket_id = m.bracket_id AND winning_entry.bracket_song_id = m.winner_entry_id
       LEFT JOIN songs sw ON sw.song_id = winning_entry.song_id
       LEFT JOIN bracket_albums winningAlbum ON winningAlbum.bracket_id=winning_entry.bracket_id AND winningAlbum.bracket_album_id=winning_entry.bracket_album_id
       WHERE r.bracket_id = ?
       ORDER BY r.round_number, w.week_number, m.matchup_number`,
      [bracketId]
    );

    const songRows = await loadBracketSongRoster(pool,bracketId);
    const songColors = await loadBracketSongColors(pool,songRows);

    const [[participantRows], [playlistRows], [sessionRows], [ballotRows]] = await Promise.all([
      pool.execute(
        `SELECT bm.user_id AS userId,u.display_name AS displayName,
                bm.finale_participant AS finaleParticipant,bm.non_finale_participant AS nonFinaleParticipant
         FROM bracket_members bm JOIN users u ON u.user_id=bm.user_id
         WHERE bm.bracket_id=? AND bm.invitation_status='accepted' ORDER BY u.display_name`, [bracketId]),
      pool.execute(
        `SELECT p.playlist_id AS playlistId,p.playlist_name AS playlistName,p.playlist_url AS playlistUrl,w.week_number AS weekNumber
         FROM bracket_playlists p LEFT JOIN bracket_weeks w ON w.bracket_id=p.bracket_id AND w.week_id=p.week_id
         WHERE p.bracket_id=? ORDER BY w.week_number,p.playlist_id`, [bracketId]),
      pool.execute('SELECT start_round_number AS startRoundNumber,status FROM bracket_finale_sessions WHERE bracket_id=?', [bracketId]),
      pool.execute(`SELECT v.matchup_id AS matchupId,v.user_id AS userId,u.display_name AS displayName,v.selected_entry_id AS selectedEntryId,
        CASE WHEN b.status='complete' OR b.completed_at IS NOT NULL OR m.winner_entry_id IS NOT NULL
          OR w.closes_at<=COALESCE(b.paused_at,NOW(6)) THEN v.comment END AS comment
        FROM votes v JOIN users u ON u.user_id=v.user_id
        JOIN matchups m ON m.bracket_id=v.bracket_id AND m.matchup_id=v.matchup_id
        JOIN bracket_weeks w ON w.bracket_id=m.bracket_id AND w.week_id=m.week_id
        JOIN brackets b ON b.bracket_id=v.bracket_id
        WHERE v.bracket_id=? AND v.submitted_at IS NOT NULL ORDER BY u.display_name,u.user_id`, [bracketId])
    ]);
    const ballotsByMatchup = new Map();
    for (const ballot of ballotRows) {
      const matchupBallots = ballotsByMatchup.get(Number(ballot.matchupId)) ?? [];
      matchupBallots.push({ userId: Number(ballot.userId), displayName: ballot.displayName, selectedEntryId: Number(ballot.selectedEntryId), comment: ballot.comment?.trim() || null });
      ballotsByMatchup.set(Number(ballot.matchupId), matchupBallots);
    }

    const roundsById = new Map();
    for (const row of roundRows) {
      if (!roundsById.has(row.roundId)) {
        roundsById.set(row.roundId, {
          roundId: row.roundId,
          roundNumber: row.roundNumber,
          name: row.roundName,
          matchups: []
        });
      }
      if (row.matchupId !== null) {
        roundsById.get(row.roundId).matchups.push({
          matchupId: row.matchupId,
          nextMatchupId: row.nextMatchupId == null ? null : Number(row.nextMatchupId),
          weekNumber: row.weekNumber,
          matchupNumber: row.matchupNumber,
          songA: row.songAEntryId === null ? null : {
            entryId: row.songAEntryId,
            boxColor: songColors.get(Number(row.songAEntryId)) ?? null,
            title: row.songATitle,
            artist: row.songAArtist, medleyTracks: row.songAMedleyTracks,
            album: row.songAAlbum,
            category: row.songACategory,
            albumCoverUrl: row.songAAlbumCoverUrl,
            youtubeUrl: row.songAYoutubeUrl,
            spotifyUrl: row.songASpotifyUrl,
            year: row.songAYear,
            region: row.songARegion,
            seed: row.songASeed
          },
          songB: row.songBEntryId === null ? null : {
            entryId: row.songBEntryId,
            boxColor: songColors.get(Number(row.songBEntryId)) ?? null,
            title: row.songBTitle,
            artist: row.songBArtist, medleyTracks: row.songBMedleyTracks,
            album: row.songBAlbum,
            category: row.songBCategory,
            albumCoverUrl: row.songBAlbumCoverUrl,
            youtubeUrl: row.songBYoutubeUrl,
            spotifyUrl: row.songBSpotifyUrl,
            year: row.songBYear,
            region: row.songBRegion,
            seed: row.songBSeed
          },
          winnerEntryId: row.winnerEntryId,
          reportedVoteCountA:row.reportedVoteCountA==null?null:Number(row.reportedVoteCountA),
          reportedVoteCountB:row.reportedVoteCountB==null?null:Number(row.reportedVoteCountB),
          tieOverrideExplanation: matchupTieOverrideExplanation(row),
          tieExplanation: matchupTieExplanation(row, ballotsByMatchup.get(Number(row.matchupId)) ?? [], row.defaultTiePolicy,
            sessionRows[0] != null && Number(row.roundNumber) >= Number(sessionRows[0].startRoundNumber)),
          randomTiebreakerVoteEntryId: row.winnerEntryId != null && row.randomTiebreakerVoteEntryId != null ? Number(row.randomTiebreakerVoteEntryId) : null,
          ballots: [...(ballotsByMatchup.get(Number(row.matchupId)) ?? []), ...(row.winnerEntryId != null && row.randomTiebreakerVoteEntryId != null ? [{ userId: null, displayName: row.tieBreakMethod === 'admin_pick' || (row.tieBreakMethod == null && row.adminTieBreakEntryId != null) ? 'Admin tiebreaker' : 'Tiebreaker vote', selectedEntryId: Number(row.randomTiebreakerVoteEntryId) }] : [])],
          winner: row.winnerTitle === null ? null : {
            title: row.winnerTitle,
            album: row.winnerAlbum,
            albumCoverUrl: row.winnerAlbumCoverUrl,
            year: row.winnerYear
          }
        });
      }
    }

    const rounds = [...roundsById.values()].sort((a, b) => a.roundNumber - b.roundNumber);
    const canViewBallots=!bracketRows[0].anonymous || !!bracketAccess?.canManage;
    for(const round of rounds) round.matchups=round.matchups.map(match=>applyBallotPrivacy(match,!!bracketRows[0].anonymous,!!bracketAccess?.canManage,authenticatedUser.userId));
    const championship = rounds.at(-1)?.matchups[0];
    send(200, {
      bracket: bracketRows[0],
      canViewBallots,
      canChat:!!Number(bracketAccess?.isParticipant), canManage:!!bracketAccess?.canManage, isCommissioner:!!Number(bracketAccess?.isCommissioner), ballotEditingRound:!!bracketAccess?.canManage ? await getBallotEditingRound(pool,bracketId) : null,
      songs: songRows.map(row => row.title),
      hasMultipleArtists: new Set(songRows.map(row=>row.artist?.trim().toLowerCase()).filter(Boolean)).size > 1,
      champion: championship?.winner ?? null,
      playlists: playlistRows,
      participants: participantRows,
      finaleSession: sessionRows[0] ?? null,
      rounds
    });
  } catch (error) {
    console.error('Bracket request failed:', error.message);
    send(500, { error: 'Could not load bracket data from MySQL. Check the server log and database setup.' });
  }
});


  return {
    server,
    startProgression() {
      if (closedWeekTimer) return;
      void runProgressionTick();
      closedWeekTimer = setInterval(() => { void runProgressionTick(); }, 15_000);
    },
    async close() {
      if (closedWeekTimer) clearInterval(closedWeekTimer);
      closedWeekTimer = undefined;
      await new Promise((resolve, reject) => server.close(error => {
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      }));
      if (closedWeekFinalization) await closedWeekFinalization;
      if (notificationRun) await notificationRun;
    }
  };
}
