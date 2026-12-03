import { Injectable, CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader) {
      throw new UnauthorizedException('Відсутній токен авторизації');
    }

    const [type, token] = authHeader.split(' ');

    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException('Невірний формат токена');
    }

    try {
      // Перевіряємо токен за допомогою глобального JwtService
      const payload = await this.jwtService.verifyAsync(token);
      
      // Зберігаємо розшифровані дані (sub — це userId) у запит
      request.user = payload; 
    } catch {
      throw new UnauthorizedException('Недійсний або прострочений токен');
    }

    return true;
  }
}