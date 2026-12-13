import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { RawWorkout, CalculatedDayMetric, ReadinessAssessment, UserProfile } from './interfaces/analytics.interface';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AnalyticsService {
  constructor(private prisma: PrismaService) {}

  // Створення запису тренування для поточного користувача
  async createWorkout(userId: string, dto: { date: string; durationSeconds: number; avgHeartRate: number; maxHeartRate: number }) {
    return this.prisma.workout.create({
      data: {
        date: dto.date,
        durationSeconds: dto.durationSeconds,
        avgHeartRate: dto.avgHeartRate,
        maxHeartRate: dto.maxHeartRate,
        userId: userId,
      },
    });
  }

  // Видалення тренування з перевіркою існування та прав власника
  async deleteWorkout(userId: string, workoutId: string) {
    const workout = await this.prisma.workout.findUnique({
      where: { id: workoutId },
    });

    if (!workout) {
      throw new NotFoundException('Тренування не знайдено');
    }

    if (workout.userId !== userId) {
      throw new ForbiddenException('Ви не маєте прав на видалення цього тренування');
    }

    return this.prisma.workout.delete({
      where: { id: workoutId },
    });
  }

  // Основний метод: збирає профіль + тренування, рахує метрики та готовність
  async getUserAnalytics(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        workouts: {
          orderBy: { date: 'asc' },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Користувача не знайдено');
    }

    // Дефолтні значення потрібні, якщо користувач ще не заповнив профіль
    const profile: UserProfile = {
      age: user.age ?? 30,
      weightKg: user.weightKg ?? 75,
    };

    const rawWorkouts: RawWorkout[] = user.workouts.map((w) => ({
      date: w.date,
      durationSeconds: w.durationSeconds,
      avgHeartRate: w.avgHeartRate,
      maxHeartRate: w.maxHeartRate,
    }));

    const metrics = this.calculateTrainingStressBalance(rawWorkouts, profile);
    const lastMetric = metrics.length > 0 ? metrics[metrics.length - 1] : null;
    const readiness = this.assessIronmanReadiness(lastMetric, profile);

    return {
      success: true,
      count: metrics.length,
      readinessAssessment: readiness,
      workouts: user.workouts,
      data: metrics,
    };
  }

  // Формула Танаки для оцінки максимального пульсу за віком
  private calculateMaxHR(age: number): number {
    return Math.round(208 - 0.7 * age);
  }

  // Розрахунок навантаження тренування (TSS) за пульсом, тривалістю та вагою
  calculateTSS(workout: RawWorkout, profile: UserProfile): number {
    const maxHR = workout.maxHeartRate || this.calculateMaxHR(profile.age);
    if (!maxHR || maxHR <= 0 || workout.avgHeartRate <= 0 || workout.durationSeconds <= 0) {
      return 0;
    }

    const intensity = workout.avgHeartRate / maxHR;
    const durationHours = workout.durationSeconds / 3600;
    const weightFactor = profile.weightKg > 75 ? 1 + (profile.weightKg - 75) * 0.005 : 1;

    const tss = durationHours * Math.pow(intensity, 2) * 100 * weightFactor;
    return Math.round(tss);
  }

  // Поденний розрахунок CTL (42 дні), ATL (7 днів) та TSB = CTL - ATL по безперервному ряду в UTC
  calculateTrainingStressBalance(workouts: RawWorkout[], profile: UserProfile): CalculatedDayMetric[] {
    if (workouts.length === 0) return [];

    // Агрегуємо TSS по датах, якщо за один день було кілька тренувань
    const tssByDate = new Map<string, number>();

    workouts.forEach((w) => {
      const dailyTss = tssByDate.get(w.date) || 0;
      tssByDate.set(w.date, dailyTss + this.calculateTSS(w, profile));
    });

    const sortedWorkoutDates = Array.from(tssByDate.keys()).sort();
    const [startYear, startMonth, startDay] = sortedWorkoutDates[0].split('-').map(Number);
    const [endYear, endMonth, endDay] = sortedWorkoutDates[sortedWorkoutDates.length - 1].split('-').map(Number);

    const currentDate = new Date(Date.UTC(startYear, startMonth - 1, startDay));
    const endDate = new Date(Date.UTC(endYear, endMonth - 1, endDay));

    const result: CalculatedDayMetric[] = [];
    let prevCTL = 0;
    let prevATL = 0;

    // Коефіцієнти згладжування для експоненційного середнього (42 і 7 днів)
    const lambdaCTL = 1 - Math.exp(-1 / 42);
    const lambdaATL = 1 - Math.exp(-1 / 7);

    // Проходимо кожен календарний день, враховуючи дні без тренувань (dailyTSS = 0)
    while (currentDate <= endDate) {
      const dateStr = currentDate.toISOString().split('T')[0];
      const dailyTSS = tssByDate.get(dateStr) || 0;

      const ctl = prevCTL + (dailyTSS - prevCTL) * lambdaCTL;
      const atl = prevATL + (dailyTSS - prevATL) * lambdaATL;
      const tsb = ctl - atl;

      result.push({
        date: dateStr,
        tss: dailyTSS,
        ctl: Number(ctl.toFixed(1)),
        atl: Number(atl.toFixed(1)),
        tsb: Number(tsb.toFixed(1)),
      });

      prevCTL = ctl;
      prevATL = atl;

      currentDate.setUTCDate(currentDate.getUTCDate() + 1);
    }

    return result;
  }

  // Підсумкова оцінка готовності (0–100%): до 60 балів за базу (CTL) і до 40 балів за форму/відновлення (TSB)
  assessIronmanReadiness(lastMetric: CalculatedDayMetric | null, profile: UserProfile): ReadinessAssessment {
    if (!lastMetric) {
      return {
        readinessPercentage: 0,
        fitnessScore: 0,
        formScore: 0,
        status: 'Немає даних',
        recommendation: 'Завантажте історію тренувань для аналізу.',
      };
    }

    const { ctl, tsb } = lastMetric;
    const targetCTL = profile.weightKg > 80 ? 105 : 95;
    const fitnessRatio = Math.min(ctl / targetCTL, 1);
    const fitnessScore = Math.round(fitnessRatio * 60);

    let formScore = 0;
    let status = '';
    let recommendation = '';

    // Спочатку перевіряємо критично низьку базу, далі — баланс форми TSB
    if (ctl < 30) {
      formScore = 10;
      status = 'Низький рівень базової підготовки';
      recommendation = `Ваш накопичений фітнес (CTL = ${ctl}) занадто низький для IRONMAN. Вам необхідно систематично тренуватися і нарощувати обсяги, а не відпочивати.`;
    } else if (tsb > 25) {
      formScore = 15;
      status = 'Втрата тонусу / Задовгий відпочинок';
      recommendation = 'Тривалий простій починає знижувати ваш накопичений фітнес. Проведіть кілька тонізуючих тренувань.';
    } else if (tsb >= 15 && tsb <= 25) {
      formScore = 40;
      status = 'Пік форми (Оптимально)';
      recommendation = 'Ваш організм ідеально відновлений і володіє достатнім фітнесом. Ви повністю готові до старту!';
    } else if (tsb > 5 && tsb < 15) {
      formScore = 30;
      status = 'Хороша готовність (Етап підводки)';
      recommendation = 'Тейперінг проходить добре. Трохи зменшіть навантаження за кілька днів до старту.';
    } else if (tsb >= -15 && tsb <= 5) {
      formScore = 20;
      status = 'Робочий стан / Легка втома';
      recommendation = 'Ви перебуваєте в робочому режимі підготовки. Продовжуйте тренування за планом.';
    } else if (tsb < -15 && tsb >= -30) {
      formScore = 10;
      status = 'Висока втома (Накопичувальний етап)';
      recommendation = 'Ви набрали хорошу базу, але втома висока. Переконайтеся, що попереду заплановано дні для відновлення.';
    } else {
      formScore = 0;
      status = 'Критична втома / Ризик перетренованості ⚠️';
      recommendation = 'Увага! Ваш показник TSB надто низький. Терміново зробіть розвантажувальні дні.';
    }

    const estimatedCaloriesBurned = Math.round(profile.weightKg * 110);

    return {
      readinessPercentage: fitnessScore + formScore,
      fitnessScore,
      formScore,
      status,
      recommendation,
      estimatedCaloriesBurned,
    };
  }
}