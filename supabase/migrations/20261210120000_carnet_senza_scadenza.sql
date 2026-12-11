-- Carnet (piani a ingressi) SENZA scadenza: contano solo gli ingressi residui.
-- Il terminale non guarda data_inizio/data_scadenza per i carnet (gemella di decidiAbbonamenti() in
-- accessi/app/js/esito.js, casi condivisi in accessi/test/casi-esito.json).
-- Priorità (decisione Loris 11/12): fra gli abbonamenti validi conta l'ULTIMO creato (creato_il), anche se è un
-- carnet e c'è ancora un open valido. Se l'ultimo carnet è esaurito, vale il precedente ancora valido.
create or replace function accessi_decidi(p_abbonamenti jsonb, p_oggi date) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  a jsonb;
  d date;
  n int;
begin
  select x into a
  from jsonb_array_elements(coalesce(p_abbonamenti, '[]'::jsonb)) x
  where (x->>'tipo' = 'scadenza' and (x->>'data_inizio')::date <= p_oggi and p_oggi <= (x->>'data_scadenza')::date)
     or (x->>'tipo' = 'ingressi' and coalesce((x->>'residuo')::int, 0) > 0)
  order by nullif(x->>'creato_il', '')::timestamptz desc nulls last,
           (x->>'data_inizio')::date desc,
           x->>'id'
  limit 1;

  if a is not null then
    if a->>'tipo' = 'ingressi' then
      n := coalesce((a->>'residuo')::int, 0);
      return jsonb_build_object(
        'esito', 'ok', 'motivo_codice', null, 'motivo', null,
        'abbonamento_id', a->>'id', 'tipo', 'ingressi', 'piano', a->>'piano',
        'data_scadenza', null, 'giorni_rimasti', null,
        'residuo_prima', n, 'residuo_dopo', n - 1);
    end if;
    return jsonb_build_object(
      'esito', 'ok', 'motivo_codice', null, 'motivo', null,
      'abbonamento_id', a->>'id', 'tipo', a->>'tipo', 'piano', a->>'piano',
      'data_scadenza', a->>'data_scadenza',
      'giorni_rimasti', (a->>'data_scadenza')::date - p_oggi,
      'residuo_prima', null, 'residuo_dopo', null);
  end if;

  if jsonb_array_length(coalesce(p_abbonamenti, '[]'::jsonb)) = 0 then
    return jsonb_build_object('esito', 'negato', 'motivo_codice', 'nessun_abbonamento', 'motivo', 'Nessun abbonamento');
  end if;

  if exists (select 1 from jsonb_array_elements(p_abbonamenti) x where x->>'tipo' = 'ingressi') then
    return jsonb_build_object('esito', 'negato', 'motivo_codice', 'ingressi_esauriti', 'motivo', 'Ingressi esauriti');
  end if;

  select min((x->>'data_inizio')::date) into d from jsonb_array_elements(p_abbonamenti) x
  where (x->>'data_inizio')::date > p_oggi;
  if d is not null then
    return jsonb_build_object('esito', 'negato', 'motivo_codice', 'non_ancora_attivo',
      'motivo', 'Abbonamento valido dal ' || accessi_fmt_data(d, p_oggi), 'data_riferimento', d);
  end if;

  select max((x->>'data_scadenza')::date) into d from jsonb_array_elements(p_abbonamenti) x;
  return jsonb_build_object('esito', 'negato', 'motivo_codice', 'scaduto',
    'motivo', 'Abbonamento scaduto il ' || accessi_fmt_data(d, p_oggi), 'data_riferimento', d);
end $$;

-- Dati per il funzionamento offline del terminale: i carnet con ingressi residui servono anche se "scaduti".

create or replace function terminale_snapshot(p_token text, p_versione text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_term uuid := terminale_autentica(p_token);
  v_oggi date := (now() at time zone 'Europe/Rome')::date;
  v_dati jsonb;
  v_ver  text;
begin
  with t as (
    select codice, socio_id from tessere where attiva and (tipo <> 'qr' or accessi_qr_attivo())
  ), s as (
    select distinct so.id, so.nome, so.cognome from soci so join t on t.socio_id = so.id
  )
  select jsonb_build_object(
    'tessere', coalesce((select jsonb_agg(jsonb_build_object('codice', codice, 'socio_id', socio_id) order by codice) from t), '[]'::jsonb),
    'soci', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'nome', nome, 'cognome', cognome) order by id) from s), '[]'::jsonb),
    'abbonamenti', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id, 'socio_id', a.socio_id,
               'tipo', case when coalesce(p.entrate, 0) > 0 then 'ingressi' else 'scadenza' end,
               'piano', p.nome, 'data_inizio', a.data_inizio, 'data_scadenza', a.data_scadenza, 'creato_il', a.creato_il,
               'residuo', case when coalesce(p.entrate, 0) > 0 then coalesce(a.entrate_residue, 0) end)
             order by a.id)
      from abbonamenti a join piani p on p.id = a.piano_id
      where a.socio_id in (select id from s)
        and a.stato is distinct from 'archiviato'
        and (a.data_scadenza >= v_oggi - 60 or (coalesce(p.entrate, 0) > 0 and coalesce(a.entrate_residue, 0) > 0))), '[]'::jsonb)
  ) into v_dati;

  -- la versione cambia anche al cambio di giorno (giorni rimasti, scadenze)
  v_ver := md5(v_dati::text || v_oggi::text);
  if p_versione is not distinct from v_ver then
    return jsonb_build_object('invariato', true, 'versione', v_ver, 'ora_server', now());
  end if;
  return v_dati || jsonb_build_object('invariato', false, 'versione', v_ver, 'ora_server', now());
end $$;

-- Abbonamenti (non archiviati) di un socio nel formato di accessi_decidi, con creato_il per la priorità
create or replace function accessi_abbonamenti_socio(p_socio uuid) returns jsonb
language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id,
           'tipo', case when coalesce(p.entrate, 0) > 0 then 'ingressi' else 'scadenza' end,
           'piano', p.nome,
           'data_inizio', a.data_inizio,
           'data_scadenza', a.data_scadenza,
           'creato_il', a.creato_il,
           'residuo', case when coalesce(p.entrate, 0) > 0 then coalesce(a.entrate_residue, 0) end)
         order by a.data_scadenza), '[]'::jsonb)
  from abbonamenti a join piani p on p.id = a.piano_id
  where a.socio_id = p_socio and a.stato is distinct from 'archiviato'
$$;
