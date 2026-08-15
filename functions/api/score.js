export async function onRequestGet({ env }) {
  const result = await env.DB.prepare(
    "SELECT * FROM match_state WHERE id = 1"
  ).first();

  return Response.json(result || {
    id: 1,
    maroc_score: 0,
    algerie_score: 0,
    minute: 0,
    status: "Avant-match"
  });
}

export async function onRequestPost({ request, env }) {
  const data = await request.json();

  const marocScore = Number(data.maroc_score);
  const algerieScore = Number(data.algerie_score);
  const minute = Number(data.minute);
  const status = String(data.status || "Avant-match");

  if (
    !Number.isInteger(marocScore) ||
    !Number.isInteger(algerieScore) ||
    !Number.isInteger(minute) ||
    marocScore < 0 ||
    algerieScore < 0 ||
    minute < 0 ||
    minute > 130
  ) {
    return Response.json(
      { error: "Données invalides" },
      { status: 400 }
    );
  }

  await env.DB.prepare(`
    UPDATE match_state
    SET maroc_score = ?,
        algerie_score = ?,
        minute = ?,
        status = ?,
        updated_at = datetime('now')
    WHERE id = 1
  `)
    .bind(
      marocScore,
      algerieScore,
      minute,
      status
    )
    .run();

  return Response.json({
    success: true,
    maroc_score: marocScore,
    algerie_score: algerieScore,
    minute,
    status
  });
}
