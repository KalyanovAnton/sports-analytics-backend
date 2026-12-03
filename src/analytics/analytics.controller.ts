import { Body, Controller, Get, Post, Delete, Param, UseGuards, Req, HttpCode, HttpStatus } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard'; // Переконайся, що шлях до твого гарда правильний

@Controller('analytics')
@UseGuards(JwtAuthGuard) // Закриваємо весь контролер — доступ лише з валідним JWT-токеном
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  // 1. Отримати всю аналітику, оцінку готовності та список тренувань поточного юзера
  @Get()
  async getAnalytics(@Req() req) {
    const userId = req.user.sub; // ID юзера, який зашитий у токен при логіні
    return this.analyticsService.getUserAnalytics(userId);
  }

  // 2. Додати нове тренування в базу для поточного юзера
  @Post('workouts')
  @HttpCode(HttpStatus.CREATED)
  async addWorkout(@Req() req, @Body() dto: { date: string; durationSeconds: number; avgHeartRate: number; maxHeartRate: number }) {
    const userId = req.user.sub;
    return this.analyticsService.createWorkout(userId, dto);
  }

  // 3. Видалити тренування за його ID (з перевіркою, чи воно належить поточному юзеру)
  @Delete('workouts/:id')
  @HttpCode(HttpStatus.OK)
  async removeWorkout(@Req() req, @Param('id') workoutId: string) {
    const userId = req.user.sub;
    return this.analyticsService.deleteWorkout(userId, workoutId);
  }
}