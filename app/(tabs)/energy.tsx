import { useEffect } from "react";
import { ScrollView, Text, View } from "react-native";
import { Button, Card, Muted, Screen, Subtitle, Title } from "@/src/components/ui";
import { toIsoLocal } from "@/src/lib/analytics/load";
import { bodyMassIndex, buildEnergyBudget } from "@/src/lib/energy/model";
import { useAuth } from "@/src/lib/auth-context";
import { colors, fonts } from "@/src/theme";

function kcal(n: number) {
  return `${Math.round(n).toLocaleString("pl-PL")} kcal`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
      <Muted>{label}</Muted>
      <Text style={{ color: colors.text, fontFamily: fonts.bodyMed, fontSize: 15 }}>{value}</Text>
    </View>
  );
}

export default function EnergyScreen() {
  const { profile, vo2, energy, energyRefreshing, energyError, refreshEnergy } = useAuth();
  const body = energy?.body;
  const day = energy?.day;

  useEffect(() => {
    const fresh =
      energy &&
      energy.day.date === toIsoLocal(new Date()) &&
      Date.now() - new Date(energy.fetchedAt).getTime() < 15 * 60 * 1000;
    if (!fresh) void refreshEnergy();
    // Odśwież przy wejściu. Dalsze wejścia w ciągu 15 min biorą zapis z telefonu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latestVo2 = [...vo2].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  const runningVo2 = latestVo2?.value;
  // Wzrost wpisany ręcznie wygrywa. Ten z BMI Garmina to tylko szacunek.
  const heightCm = profile.heightCm ?? body?.heightCm;
  const heightEstimated = profile.heightCm === undefined && body?.heightCm !== undefined;
  const budget = buildEnergyBudget({
    sex: profile.sex,
    age: body?.age ?? profile.age,
    heightCm,
    weightKg: body?.weightKg ?? profile.weightKg,
    bmrKcal: day?.bmrKcal,
    activeKcal: day?.activeKcal,
    workoutKcal: day?.workouts.reduce((sum, workout) => sum + (workout.kcal ?? 0), 0),
    workoutCount: day?.workouts.length,
  });
  const workoutKcal = day?.workouts.reduce((sum, workout) => sum + (workout.kcal ?? 0), 0) ?? 0;
  const bmi = bodyMassIndex(body?.weightKg ?? profile.weightKg, heightCm);
  const intensity =
    day?.moderateMin !== undefined || day?.vigorousMin !== undefined
      ? (day.moderateMin ?? 0) + (day.vigorousMin ?? 0)
      : undefined;

  return (
    <Screen testID="energy-screen">
      <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <Card accent>
          <Title>Energia</Title>
          <Muted>
            Wiek, waga i kalorie dnia schodzą z Garmin Connect, wzrost i płeć ustawiasz w Ustawieniach.
            Budżet mówi, ile zjeść, żeby utrzymać wagę — bez treningu i po doliczeniu dzisiejszej jednostki.
          </Muted>
        </Card>

        <Card>
          <Subtitle>Dziś możesz zjeść</Subtitle>
          <Text style={{ fontFamily: fonts.display, fontSize: 42, color: colors.primary }}>
            {budget ? kcal(budget.eatToday) : "—"}
          </Text>
          {budget ? (
            <>
              <Row label="Bez treningu" value={kcal(budget.eatWithoutWorkout)} />
              <Muted>
                {budget.hasWorkout
                  ? `Trening dodał ${kcal(Math.max(0, budget.eatToday - budget.eatWithoutWorkout))} do budżetu dnia wolnego.`
                  : "Dziś nie ma treningu. Po synchronizacji jednostki ta liczba urośnie o jej kalorie."}
              </Muted>
              <Muted>
                {`${
                  budget.bmrSource === "garmin"
                    ? "Spoczynkowe kcal z zegarka."
                    : "Spoczynkowe kcal ze wzoru Mifflina, z wieku i wagi z Garmina oraz wzrostu i płci z profilu."
                } Dzień bez treningu to spoczynkowe × 1,2 plus ruch poza jednostką.`}
              </Muted>
            </>
          ) : (
            <Muted>
              Budżet wymaga wzrostu, wagi i wieku. Uzupełnij wzrost w Ustawieniach, a wagę i wiek pobierz z Garmina.
            </Muted>
          )}
          {energyError ? (
            <View testID="energy-error">
              <Muted>{energyError}</Muted>
            </View>
          ) : null}
          {energy?.issues?.length ? (
            <View testID="energy-issues" style={{ gap: 4 }}>
              <Muted>Garmin nie oddał części danych (zostają poprzednie wartości):</Muted>
              {energy.issues.map((text) => (
                <Muted key={text}>{`• ${text}`}</Muted>
              ))}
            </View>
          ) : null}
          <Button
            testID="energy-refresh"
            title={energyRefreshing ? "Pobieram z Garmina…" : "Odśwież z Garmina"}
            onPress={() => void refreshEnergy()}
            disabled={energyRefreshing}
          />
        </Card>

        {budget ? (
          <Card>
            <Subtitle>Skład budżetu</Subtitle>
            <Row
              label="Spoczynkowe"
              value={`${kcal(budget.bmr)}${budget.bmrSource === "garmin" ? " · Garmin" : " · szacunek"}`}
            />
            <Row label="Aktywne" value={kcal(budget.activeKcal)} />
            <Row label="Trening" value={workoutKcal > 0 ? kcal(workoutKcal) : budget.hasWorkout ? "w aktywnych" : "brak"} />
            {day?.totalKcal !== undefined ? <Row label="Spalone łącznie" value={kcal(day.totalKcal)} /> : null}
            {day?.consumedKcal !== undefined ? (
              <Row label="Zjedzone wg Garmina" value={kcal(day.consumedKcal)} />
            ) : null}
            {day?.workouts.map((workout, index) => (
              <Row
                key={`${workout.name}-${index}`}
                label={workout.name}
                value={workout.kcal !== undefined ? kcal(workout.kcal) : "bez kcal"}
              />
            ))}
          </Card>
        ) : null}

        <Card>
          <Subtitle>Ciało z Garmina</Subtitle>
          <Row label="Wiek" value={body?.age !== undefined ? `${body.age}` : "—"} />
          <Row
            label="Wiek sprawnościowy"
            value={
              body?.fitnessAge !== undefined
                ? body.fitnessAge.toLocaleString("pl-PL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
                : "—"
            }
          />
          <Row
            label="Wzrost"
            value={heightCm !== undefined ? `${heightCm} cm${heightEstimated ? " · z BMI Garmina" : ""}` : "—"}
          />
          <Row
            label="Waga"
            value={
              body?.weightKg !== undefined
                ? `${body.weightKg.toLocaleString("pl-PL")} kg${body.weightDate ? ` · ${body.weightDate}` : ""}`
                : "—"
            }
          />
          <Row
            label="BMI"
            value={
              bmi
                ? `${bmi.value.toLocaleString("pl-PL", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} · ${bmi.band}`
                : "—"
            }
          />
          <Row label="Płeć (profil)" value={profile.sex === "female" ? "kobieta" : profile.sex === "male" ? "mężczyzna" : "—"} />
          {body?.bodyFatPct !== undefined ? (
            <Row label="Tłuszcz" value={`${body.bodyFatPct.toLocaleString("pl-PL")} %`} />
          ) : null}
          {body?.muscleKg !== undefined ? (
            <Row label="Mięśnie" value={`${body.muscleKg.toLocaleString("pl-PL")} kg`} />
          ) : null}
        </Card>

        <Card>
          <Subtitle>Pułap tlenowy</Subtitle>
          <Row
            label="VO2max bieg"
            value={runningVo2 !== undefined ? runningVo2.toFixed(1) : "—"}
          />
          {latestVo2 ? (
            <Muted>{`Ostatni pomiar VO2 z synchronizacji: ${latestVo2.date}.`}</Muted>
          ) : (
            <Muted>Personal API Garmina nie udostępnia VO2max. Wartość pojawi się, jeśli jest w aktywnościach.</Muted>
          )}
        </Card>

        {day ? (
          <Card>
            <Subtitle>Dzień z zegarka</Subtitle>
            {day.steps !== undefined ? (
              <Row
                label="Kroki"
                value={
                  day.stepGoal
                    ? `${day.steps.toLocaleString("pl-PL")} / ${day.stepGoal.toLocaleString("pl-PL")}`
                    : day.steps.toLocaleString("pl-PL")
                }
              />
            ) : null}
            {day.distanceM !== undefined ? (
              <Row label="Dystans" value={`${(day.distanceM / 1000).toFixed(1)} km`} />
            ) : null}
            {day.restingHr !== undefined ? <Row label="Tętno spoczynkowe" value={`${day.restingHr}`} /> : null}
            {day.minHr !== undefined || day.maxHr !== undefined ? (
              <Row
                label="Tętno min / max"
                value={`${day.minHr ?? "—"} / ${day.maxHr ?? "—"}`}
              />
            ) : null}
            {day.stressAvg !== undefined ? (
              <Row
                label="Stres"
                value={day.stressMax !== undefined ? `${day.stressAvg} (max ${day.stressMax})` : `${day.stressAvg}`}
              />
            ) : null}
            {day.bodyBatteryHigh !== undefined ? (
              <Row
                label="Body Battery"
                value={`${day.bodyBatteryLow ?? "—"}–${day.bodyBatteryHigh}`}
              />
            ) : null}
            {intensity !== undefined ? (
              <Row
                label="Minuty intensywne"
                value={day.intensityGoal ? `${intensity} / ${day.intensityGoal}` : `${intensity}`}
              />
            ) : null}
            {day.floors !== undefined ? <Row label="Piętra" value={`${day.floors}`} /> : null}
            {day.spo2 !== undefined ? (
              <Row label="SpO2" value={day.spo2Low !== undefined ? `${day.spo2}% (min ${day.spo2Low})` : `${day.spo2}%`} />
            ) : null}
            {day.respiration !== undefined ? <Row label="Oddech" value={`${day.respiration}/min`} /> : null}
            <Muted>{`Dane z ${day.date}. Odśwież po treningu, żeby doliczyć jego kalorie.`}</Muted>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
