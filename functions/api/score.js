export async function onRequestGet({ env }) {
  try {
    const db = getDatabase(env);

    await ensureEventsTable(db);

    const state = await getMatchState(db);
    const events = await getEvents(db);

    return json({
      maroc_score: state.maroc_score,
      algerie_score: state.algerie_score,
      status: state.status,
      clock: getClock(state),
      events
    });

  } catch (error) {
    console.error("GET /api/score:", error);

    return json({
      error: "Impossible de récupérer l'état du match."
    }, 500);
  }
}


export async function onRequestPost({ request, env }) {
  try {
    const db = getDatabase(env);

    await ensureEventsTable(db);

    // Protection du panneau de contrôle
    const adminKey = env.ADMIN_KEY;

    if (!adminKey) {
      return json({
        error: "Configuration serveur incomplète."
      }, 500);
    }

    const providedKey =
      request.headers.get("X-Admin-Key");

    if (!providedKey || providedKey !== adminKey) {
      return json({
        error: "Accès refusé."
      }, 401);
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return json({
        error: "Requête JSON invalide."
      }, 400);
    }

    const action = body?.action;

    if (!action) {
      return json({
        error: "Action manquante."
      }, 400);
    }


    // =========================
    // ÉTAT ACTUEL
    // =========================

    const state = await getMatchState(db);


    // =========================
    // DÉMARRER
    // =========================

    if (action === "start") {

      if (
        state.clock_status === "running"
      ) {
        return await currentResponse(db);
      }

      await db.prepare(`
        UPDATE match_state
        SET
          clock_status = 'running',
          clock_started_at = ?,
          status = 'En direct',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `)
      .bind(Date.now())
      .run();

      return await currentResponse(db);
    }


    // =========================
    // MI-TEMPS
    // =========================

    if (action === "pause") {

      const elapsed =
        calculateElapsedSeconds(state);

      await db.prepare(`
        UPDATE match_state
        SET
          elapsed_seconds = ?,
          clock_status = 'paused',
          clock_started_at = NULL,
          status = 'Mi-temps',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `)
      .bind(elapsed)
      .run();

      return await currentResponse(db);
    }


    // =========================
    // REPRENDRE
    // =========================

    if (action === "resume") {

      await db.prepare(`
        UPDATE match_state
        SET
          clock_status = 'running',
          clock_started_at = ?,
          status = 'En direct',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `)
      .bind(Date.now())
      .run();

      return await currentResponse(db);
    }


    // =========================
    // FIN DU MATCH
    // =========================

    if (action === "finish") {

      const elapsed =
        calculateElapsedSeconds(state);

      await db.prepare(`
        UPDATE match_state
        SET
          elapsed_seconds = ?,
          clock_status = 'finished',
          clock_started_at = NULL,
          status = 'Fin du match',
          updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `)
      .bind(elapsed)
      .run();

      return await currentResponse(db);
    }


    // =========================
    // BUT
    // =========================

    if (action === "goal") {

      const team =
        normalizeTeam(body.team);

      if (!team) {
        return json({
          error: "Équipe invalide."
        }, 400);
      }

      const player =
        normalizePlayer(body.player);

      if (!player) {
        return json({
          error: "Buteuse manquante."
        }, 400);
      }

      const elapsed =
        calculateElapsedSeconds(state);

      const minute =
        footballMinute(elapsed);

      const penalty =
        body.penalty === true ? 1 : 0;


      await db.batch([

        db.prepare(`
          INSERT INTO match_events
          (
            type,
            team,
            player,
            card,
            penalty,
            minute,
            created_at
          )
          VALUES
          (
            'goal',
            ?,
            ?,
            NULL,
            ?,
            ?,
            CURRENT_TIMESTAMP
          )
        `)
        .bind(
          team,
          player,
          penalty,
          minute
        ),

        db.prepare(`
          UPDATE match_state
          SET
            maroc_score =
              CASE
                WHEN ? = 'maroc'
                THEN maroc_score + 1
                ELSE maroc_score
              END,

            algerie_score =
              CASE
                WHEN ? = 'algerie'
                THEN algerie_score + 1
                ELSE algerie_score
              END,

            updated_at = CURRENT_TIMESTAMP

          WHERE id = 1
        `)
        .bind(team, team)

      ]);

      return await currentResponse(db);
    }


    // =========================
    // CARTON
    // =========================

    if (action === "card") {

      const team =
        normalizeTeam(body.team);

      if (!team) {
        return json({
          error: "Équipe invalide."
        }, 400);
      }

      const card =
        body.card === "jaune" ||
        body.card === "rouge"
          ? body.card
          : null;

      if (!card) {
        return json({
          error: "Type de carton invalide."
        }, 400);
      }

      const elapsed =
        calculateElapsedSeconds(state);

      const minute =
        footballMinute(elapsed);


      await db.prepare(`
        INSERT INTO match_events
        (
          type,
          team,
          player,
          card,
          penalty,
          minute,
          created_at
        )
        VALUES
        (
          'card',
          ?,
          NULL,
          ?,
          0,
          ?,
          CURRENT_TIMESTAMP
        )
      `)
      .bind(
        team,
        card,
        minute
      )
      .run();

      return await currentResponse(db);
    }


    // =========================
    // ANNULER
    // =========================

    if (action === "undo") {

      const last =
        await db.prepare(`
          SELECT *
          FROM match_events
          ORDER BY id DESC
          LIMIT 1
        `)
        .first();

      if (!last) {
        return json({
          error: "Aucune action à annuler."
        }, 400);
      }


      // Si c'était un but,
      // on remet le score à jour.

      if (last.type === "goal") {

        if (last.team === "maroc") {

          await db.prepare(`
            UPDATE match_state
            SET
              maroc_score =
                CASE
                  WHEN maroc_score > 0
                  THEN maroc_score - 1
                  ELSE 0
                END,
              updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
          `)
          .run();

        }


        if (last.team === "algerie") {

          await db.prepare(`
            UPDATE match_state
            SET
              algerie_score =
                CASE
                  WHEN algerie_score > 0
                  THEN algerie_score - 1
                  ELSE 0
                END,
              updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
          `)
          .run();

        }

      }


      await db.prepare(`
        DELETE FROM match_events
        WHERE id = ?
      `)
      .bind(last.id)
      .run();

      return await currentResponse(db);
    }


    return json({
      error: "Action inconnue."
    }, 400);


  } catch (error) {

    console.error("POST /api/score:", error);

    return json({
      error: "Erreur interne du serveur."
    }, 500);
  }
}


// =====================================
// DATABASE
// =====================================

function getDatabase(env) {

  if (!env?.DB) {
    throw new Error("Binding D1 DB introuvable.");
  }

  return env.DB;
}


async function ensureEventsTable(db) {

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS match_events (

      id INTEGER PRIMARY KEY AUTOINCREMENT,

      type TEXT NOT NULL,

      team TEXT,

      player TEXT,

      card TEXT,

      penalty INTEGER DEFAULT 0,

      minute INTEGER DEFAULT 0,

      created_at TEXT DEFAULT CURRENT_TIMESTAMP

    )
  `)
  .run();
}


async function getMatchState(db) {

  const state =
    await db.prepare(`
      SELECT *
      FROM match_state
      WHERE id = 1
      LIMIT 1
    `)
    .first();

  if (!state) {
    throw new Error(
      "match_state id=1 introuvable."
    );
  }

  return state;
}


async function getEvents(db) {

  const result =
    await db.prepare(`
      SELECT
        id,
        type,
        team,
        player,
        card,
        penalty,
        minute,
        created_at

      FROM match_events

      ORDER BY id ASC
    `)
    .all();

  return result.results || [];
}


// =====================================
// CHRONO
// =====================================

function calculateElapsedSeconds(state) {

  let seconds =
    Number(state.elapsed_seconds || 0);

  if (
    state.clock_status === "running" &&
    state.clock_started_at
  ) {

    const additional =
      Math.floor(
        (
          Date.now() -
          Number(state.clock_started_at)
        ) / 1000
      );

    seconds += Math.max(0, additional);
  }

  return Math.max(0, seconds);
}


function getClock(state) {

  const seconds =
    calculateElapsedSeconds(state);

  return {

    seconds,

    display:
      formatClock(seconds),

    status:
      state.clock_status || "stopped"

  };
}


function formatClock(seconds) {

  const minutes =
    Math.floor(seconds / 60)
      .toString()
      .padStart(2, "0");

  const secs =
    (seconds % 60)
      .toString()
      .padStart(2, "0");

  return `${minutes}:${secs}`;
}


// =====================================
// MINUTE FOOTBALL
// =====================================

function footballMinute(seconds) {

  const minute =
    Math.floor(seconds / 60) + 1;

  return Math.max(1, minute);
}


// =====================================
// VALIDATION
// =====================================

function normalizeTeam(team) {

  if (team === "maroc") {
    return "maroc";
  }

  if (team === "algerie") {
    return "algerie";
  }

  return null;
}


function normalizePlayer(player) {

  if (
    typeof player !== "string"
  ) {
    return null;
  }

  const clean =
    player.trim();

  if (
    clean.length < 2 ||
    clean.length > 80
  ) {
    return null;
  }

  return clean;
}


// =====================================
// RESPONSE
// =====================================

async function currentResponse(db) {

  const state =
    await getMatchState(db);

  const events =
    await getEvents(db);

  return json({

    maroc_score:
      Number(state.maroc_score || 0),

    algerie_score:
      Number(state.algerie_score || 0),

    status:
      state.status || "Avant-match",

    clock:
      getClock(state),

    events

  });
}


function json(data, status = 200) {

  return new Response(
    JSON.stringify(data),
    {
      status,

      headers: {
        "Content-Type":
          "application/json; charset=utf-8",

        "Cache-Control":
          "no-store"
      }
    }
  );
}
